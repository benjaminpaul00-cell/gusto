import { BREAKFASTS, ALCOHOLS, CUISINES, DIETS, EXTRAS, MEALS, STORES, STYLES, type PlanRequest } from "../../shared/options";
import { checkRateLimit, enqueue, loadPlannerData, loadPlannerDataFor, type Env } from "./db";
import { getImage } from "./images";
import { replenishBreakfasts, cleanup, enqueueDietTagging, enqueueMacroTagging, runJobs, savePrices, seed, type BookRecipe } from "./jobs";
import type { StoreMatch } from "./epiceries";
import { planMenu, planMenuChecked, replacementOptions } from "./planner";
import { getSection, importExternal, listSection, moderate, moderationPage, priceSection, rateSection, searchRecipe, submitRecipe, setSectionPhoto, underLimit } from "./section";
import { lookupIngredientPrice } from "./ingredientPrice";
import { findFreePhoto } from "./freePhoto";
import { imagePrompt, mistralImage } from "./ai";

const json = (env: Env, body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors(env), ...extra },
  });

const cors = (env: Env) => ({
  "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
});

function sanitize(body: any): PlanRequest {
  const pick = <T extends string>(list: readonly { id: T }[], vals: unknown): T[] =>
    Array.isArray(vals) ? [...new Set(vals.filter((v): v is T => list.some((x) => x.id === v)))] : [];
  // Plusieurs épiceries possibles ; « store » (la première) reste pour l'affichage et les anciens clients
  const stores = pick(STORES, Array.isArray(body?.stores) && body.stores.length ? body.stores : [body?.store]);
  return {
    store: stores[0] ?? (undefined as never),
    stores,
    specialsOnly: !!body?.specialsOnly,
    breakfast: BREAKFASTS.find(b => b.id === body?.breakfast)?.id ?? "traditional",
    meals: pick(MEALS, body?.meals),
    weeks: Math.round(Number(body?.weeks)),
    people: Math.round(Number(body?.people)),
    cuisines: pick(CUISINES, body?.cuisines),
    styles: pick(STYLES, body?.styles),
    diets: pick(DIETS, body?.diets),
    budget: Math.round(Number(body?.budget) * 100) / 100,
    onlyStore: !!body?.onlyStore,
    // Diète par macros (validée en détail par macroPlan), alcool et extras (shake, noix, huiles)
    ...(body?.macros && typeof body.macros === "object"
      ? { macros: { kcal: Number(body.macros.kcal), protein: Number(body.macros.protein), carbs: Number(body.macros.carbs), fat: Number(body.macros.fat) } }
      : {}),
    ...(body?.habits && typeof body.habits === "object"
      ? { habits: {
          alcohol: (Array.isArray(body.habits.alcohol) ? body.habits.alcohol : [])
            .filter((a: any) => ALCOHOLS.some((x) => x.id === a?.id) && Number(a?.perWeek) > 0)
            .slice(0, ALCOHOLS.length)
            .map((a: any) => ({ id: a.id, perWeek: Math.min(70, Math.round(Number(a.perWeek))) })),
          extras: (Array.isArray(body.habits.extras) ? body.habits.extras : [])
            .filter((e: any) => EXTRAS.some((x) => x.id === e?.id) && Number(e?.perDay) > 0)
            .slice(0, EXTRAS.length)
            .map((e: any) => ({ id: e.id, perDay: Math.min(300, Math.round(Number(e.perDay))) })),
        } }
      : {}),
  };
}

async function handlePlan(req: Request, env: Env, mode: "plan" | "edit" | "alternatives" = "plan"): Promise<Response> {
  const ip = req.headers.get("CF-Connecting-IP") ?? "inconnu";
  if (!(await checkRateLimit(env, ip))) {
    return json(env, { ok: false, reason: "rate_limited", message: "Limite quotidienne atteinte. Réessayez demain." }, 429);
  }
  const body: any = await req.json().catch(() => null);
  const request = sanitize(body);
  if ((mode !== "plan" && !body?.edit) || (body?.diets && (!Array.isArray(body.diets) || body.diets.some((d: any) => !request.diets.includes(d)))))
    return json(env, { ok: false, reason: "invalid", message: "Menu ou restrictions non reconnus." }, 400);
  const data = await loadPlannerDataFor(env, request.stores?.length ? request.stores : [request.store ?? "maxi"]);
  const base = env.PUBLIC_API_URL.replace(/\/$/, "");
  const image = (r: { image: string | null }) => r.image ? `${base}/img/${r.image}` : null;
  const result = mode === "alternatives" ? replacementOptions(request, data, image, body.edit)
    : mode === "edit" ? planMenu(request, data, image, body.edit) : planMenuChecked(request, data, image);
  return json(env, result, result.ok ? 200 : result.reason === "invalid" ? 400 : 200);
}

/** Budget minimum vérifié pour les choix du formulaire : le planificateur l'essaie vraiment avant de le proposer. */
async function handleMinimum(req: Request, env: Env): Promise<Response> {
  const ip = req.headers.get("CF-Connecting-IP") ?? "inconnu";
  if (!(await underLimit(env, ip, "minimum", 80))) return json(env, { ok: false, message: "Limite quotidienne atteinte." }, 429);
  const request = sanitize({ ...((await req.json().catch(() => null)) ?? {}), budget: 10 });
  const data = await loadPlannerDataFor(env, request.stores?.length ? request.stores : [request.store ?? "maxi"]);
  const res = planMenuChecked(request, data, () => null);
  if (!res.ok && !(res.reason === "budget" && res.minBudget)) return json(env, { ok: false, message: res.message });
  const minBudget = res.ok ? 10 : res.minBudget!;
  // Diète par macros : budget pour atteindre la cible à 100 % (vérifié en recalculant)
  let full = minBudget;
  for (let k = 0; k < 4; k++) {
    const again = planMenu({ ...request, budget: full }, data, () => null);
    if (!again.ok || !again.fullBudget || again.fullBudget <= full) break;
    full = again.fullBudget;
  }
  return json(env, { ok: true, minBudget, fullBudget: full });
}

async function handleSection(req: Request, env: Env, path: string): Promise<Response> {
  const url = new URL(req.url);
  const ip = req.headers.get("CF-Connecting-IP") ?? "inconnu";
  const body = async () => (await req.json().catch(() => null)) as any;
  const param = (k: string) => url.searchParams.get(k) ?? undefined;
  if (path === "/api/section" && req.method === "GET")
    return json(env, await listSection(env, { source: param("source"), sort: param("tri"), q: param("q"), limit: Number(param("limit")) || undefined, offset: Number(param("offset")) || undefined }));
  if (path === "/api/section/recherche" && req.method === "POST") return json(env, await searchRecipe(env, String((await body())?.q ?? ""), ip));
  if (path === "/api/section/partager" && req.method === "POST") return json(env, await submitRecipe(env, await body(), ip));
  const m = path.match(/^\/api\/section\/([^/]+)(?:\/(prix|vote))?$/);
  if (!m) return json(env, { ok: false, message: "Introuvable" }, 404);
  const id = decodeURIComponent(m[1]);
  if (!m[2] && req.method === "GET") {
    const r = await getSection(env, id, param("votant"));
    return r ? json(env, r) : json(env, { ok: false, message: "Recette introuvable" }, 404);
  }
  if (m[2] === "prix" && req.method === "POST") {
    const r = await priceSection(env, id, await body());
    return r ? json(env, r) : json(env, { ok: false, message: "Recette introuvable" }, 404);
  }
  if (m[2] === "vote" && req.method === "POST") return json(env, await rateSection(env, id, await body(), ip));
  return json(env, { ok: false, message: "Introuvable" }, 404);
}

async function handleImage(key: string, env: Env): Promise<Response> {
  const img = await getImage(env, key);
  if (!img) return new Response("Introuvable", { status: 404 });
  return new Response(img.body, {
    headers: {
      "Content-Type": img.type,
      "Cache-Control": "public, max-age=31536000, immutable", // chaque version d'image a sa propre clé
      ...cors(env),
    },
  });
}

// ---------- Administration (protégée par ADMIN_TOKEN) ----------

function authorized(req: Request, env: Env): boolean {
  const url = new URL(req.url);
  const token = url.searchParams.get("token") ?? req.headers.get("Authorization")?.replace("Bearer ", "");
  return !!env.ADMIN_TOKEN && token === env.ADMIN_TOKEN;
}

async function adminImages(env: Env, token: string): Promise<Response> {
  const rows = await env.DB.prepare(
    "SELECT id, name, cuisine, image_key, status FROM recipes ORDER BY created_at DESC LIMIT 120",
  ).all<{ id: string; name: string; cuisine: string; image_key: string | null; status: string }>();
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const cards = rows.results
    .map(
      (r) => `<figure class="${r.status}">
  ${r.image_key ? `<img src="/img/${esc(r.image_key)}" loading="lazy" alt="">` : `<div class="empty">Image en attente</div>`}
  <figcaption>${esc(r.name)}<small>${esc(r.cuisine)}</small></figcaption>
  <form method="post" action="/admin/regen/${esc(r.id)}?token=${esc(token)}"><button>Regénérer l’image</button></form>
  <form method="post" action="/admin/toggle/${esc(r.id)}?token=${esc(token)}"><button>${r.status === "active" ? "Retirer la recette" : "Remettre la recette"}</button></form>
</figure>`,
    )
    .join("\n");
  const html = `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gusto — images</title>
<style>
body{font-family:system-ui,sans-serif;margin:24px;background:#f4f6f2;color:#1c2a22}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:16px}
figure{margin:0;background:#fff;border-radius:10px;overflow:hidden;border:1px solid #d6ddd3}
figure.rejected{opacity:.4}
img,.empty{width:100%;aspect-ratio:1;object-fit:cover;display:block;background:#e3e8df}
.empty{display:grid;place-items:center;color:#6b7a70}
figcaption{padding:8px 10px;font-size:14px}small{display:block;color:#6b7a70}
form{margin:0 10px 8px}button{width:100%;padding:6px;border-radius:6px;border:1px solid #2e6b4f;background:#fff;color:#2e6b4f;cursor:pointer}
</style><h1>Dernières recettes</h1><div class="grid">${cards}</div></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

async function adminStatus(env: Env): Promise<Response> {
  const [jobs, recipes, ingredients, priced, errors] = await env.DB.batch([
    env.DB.prepare("SELECT kind, status, COUNT(*) AS n FROM jobs GROUP BY kind, status"),
    env.DB.prepare("SELECT cuisine, meal, COUNT(*) AS n, SUM(image_key IS NOT NULL) AS images FROM recipes WHERE status = 'active' GROUP BY cuisine, meal"),
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM ingredients GROUP BY status"),
    env.DB.prepare("SELECT store, COUNT(*) AS n FROM store_products GROUP BY store"),
    env.DB.prepare("SELECT kind, attempts, last_error FROM jobs WHERE last_error IS NOT NULL ORDER BY id DESC LIMIT 5"),
  ]);
  return json(env, { jobs: jobs.results, recipes: recipes.results, ingredients: ingredients.results, priced: priced.results, errors: errors.results });
}

async function handleAdmin(req: Request, env: Env, path: string): Promise<Response> {
  if (!authorized(req, env)) return new Response("Non autorisé", { status: 401 });
  const token = new URL(req.url).searchParams.get("token") ?? "";
  const back = () => Response.redirect(new URL(`/admin/images?token=${encodeURIComponent(token)}`, req.url).toString(), 303);

  if (path === "/admin/images") return adminImages(env, token);
  // Section Recettes : modération des recettes partagées et import des recettes externes
  if (path === "/admin/moderation") return new Response(await moderationPage(env, token), { headers: { "Content-Type": "text/html; charset=utf-8" } });
  const mod = path.match(/^\/admin\/moderation\/([^/]+)\/(publier|refuser)$/);
  if (mod && req.method === "POST") {
    await moderate(env, decodeURIComponent(mod[1]), mod[2] as "publier" | "refuser");
    return Response.redirect(new URL(`/admin/moderation?token=${encodeURIComponent(token)}`, req.url).toString(), 303);
  }
  if (path === "/admin/import-externes" && req.method === "POST") {
    const body: any = await req.json().catch(() => null);
    return json(env, await importExternal(env, Array.isArray(body?.recipes) ? body.recipes : []));
  }
  const photo = path.match(/^\/admin\/section-photo\/([^/]+)$/);
  if (photo && req.method === "POST") return json(env, await setSectionPhoto(env, decodeURIComponent(photo[1]), await req.json().catch(() => null)));
  if (path === "/admin/status") return adminStatus(env);
  // Modèles disponibles chez Groq (pour choisir GROQ_MODEL quand un modèle est retiré)
  // Diagnostic : épiceries.ca répond-il au serveur ? (requête normale, identifiée comme Gusto)
  if (path === "/admin/test-epiceries") {
    const r = await fetch("https://epiceries.ca/api?endpoint=search&q=lait&limit=1", { headers: { "User-Agent": "Gusto (planificateur de menus)" } });
    return json(env, { status: r.status, body: (await r.text()).slice(0, 200) });
  }
  // Essai d'une photo par Mistral : renvoie l'image ou l'erreur
  if (path === "/admin/test-image") {
    try {
      const img = await mistralImage(env, imagePrompt("poulet aux arachides", "haïtienne"));
      return new Response(img.bytes, { headers: { "Content-Type": img.type } });
    } catch (e) {
      return json(env, { error: (e as Error).message }, 502);
    }
  }
  if (path === "/admin/ai-models") {
    if (!env.GROQ_API_KEY) return json(env, { groq: null });
    const r = await fetch("https://api.groq.com/openai/v1/models", { headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` } });
    const d: any = await r.json().catch(() => ({}));
    return json(env, { status: r.status, groq: (d.data ?? []).map((m: any) => ({ id: m.id, ctx: m.context_window, active: m.active })) });
  }
  // Ingrédients dont les prix sont absents ou datent de plus de 5 jours (pour scripts/prix.mjs)
  if (path === "/admin/prices/pending") {
    const limit = Math.min(100, Number(new URL(req.url).searchParams.get("limit")) || 30);
    const rows = await env.DB.prepare(
      `SELECT name, search_terms, categories FROM ingredients WHERE status = 'resolved' AND (prices_checked_at IS NULL OR prices_checked_at < ?)
       ORDER BY prices_checked_at IS NOT NULL, prices_checked_at LIMIT ?`,
    ).bind(Date.now() - 5 * 86400_000, limit).all<{ name: string; search_terms: string | null; categories: string | null }>();
    return json(env, { items: rows.results.map((r) => ({ name: r.name, terms: JSON.parse(r.search_terms || "[]"), categories: JSON.parse(r.categories || "[]") })) });
  }
  // Produits annoncés en rabais dont l'historique n'a pas été analysé depuis 6 jours (scripts/historique.mjs)
  if (path === "/admin/prices/discounted") {
    const limit = Math.min(200, Number(new URL(req.url).searchParams.get("limit")) || 50);
    const rows = await env.DB.prepare(
      `SELECT DISTINCT product_id, store, price FROM store_products WHERE discounted = 1 AND (history_at IS NULL OR history_at < ?)
       ORDER BY product_id, store LIMIT ?`,
    ).bind(Date.now() - 6 * 86400_000, limit).all<{ product_id: string; store: string; price: number }>();
    return json(env, { items: rows.results.map((r) => ({ productId: r.product_id, store: r.store, price: r.price })) });
  }
  if (req.method !== "POST") return new Response("Méthode non permise", { status: 405 });

  // Résultat de l'analyse de l'historique : { items: [{ productId, store, price, regularPrice, lowPrice, discounted, deal }] }
  if (path === "/admin/prices/history") {
    const body: any = await req.json().catch(() => null);
    const n = (x: unknown) => (typeof x === "number" && x > 0 && x < 1000 ? x : null);
    let saved = 0;
    for (const it of Array.isArray(body?.items) ? body.items.slice(0, 200) : []) {
      if (typeof it?.productId !== "string" || typeof it?.store !== "string" || !n(it.price)) continue;
      const deal = ["vrai", "plancher", "faux"].includes(it.deal) ? it.deal : null;
      const regular = Math.max(it.price, n(it.regularPrice) ?? it.price);
      await env.DB.prepare(
        `UPDATE store_products SET discounted = ?, regular_price = ?, low_price = ?, deal = ?, history_at = ?
         WHERE product_id = ? AND store = ? AND ABS(price - ?) < 0.005`,
      ).bind(it.discounted ? 1 : 0, regular, n(it.lowPrice), deal, Date.now(), it.productId, it.store, it.price).run();
      saved++;
    }
    return json(env, { saved });
  }

  // Recueil de recettes (scripts/importer-recueil.mjs) : { recipes: BookRecipe[] }, mis en file par 2
  if (path === "/admin/import" && req.method === "POST") {
    const body: any = await req.json().catch(() => null);
    const cuisines = new Set(CUISINES.map((c) => c.id as string));
    const meals = new Set(MEALS.map((m) => m.id as string));
    const list: BookRecipe[] = (Array.isArray(body?.recipes) ? body.recipes : []).filter((r: any) =>
      typeof r?.name === "string" && cuisines.has(r.cuisine) && meals.has(r.meal) && Array.isArray(r.ingredients) && typeof r.steps === "string");
    let jobs = 0;
    for (let i = 0; i < list.length; i += 2) { await enqueue(env, "import_recipes", { recipes: list.slice(i, i + 2) }); jobs++; }
    return json(env, { received: list.length, jobs });
  }
  // Classe toutes les recettes pour « sans lactose » et « diabétique »
  if (path === "/admin/tag-diets" && req.method === "POST") return json(env, await enqueueDietTagging(env));
  // Glucides et lipides des recettes qui n'en ont pas encore (diète par macros)
  if (path === "/admin/tag-macros" && req.method === "POST") return json(env, await enqueueMacroTagging(env));
  if (path === "/admin/seed") return json(env, { queued: await seed(env) });
  // Prix envoyés par scripts/prix.mjs : { items: [{ ingredient, matches: StoreMatch[] }] }
  if (path === "/admin/prices") {
    const body: any = await req.json().catch(() => null);
    const stores = new Set(STORES.map((s) => s.id as string));
    const ok = (m: any): m is StoreMatch =>
      m && stores.has(m.store) && typeof m.productId === "string" && typeof m.productName === "string" &&
      ["g", "ml", "unite"].includes(m.sizeUnit) && m.sizeQty > 0 && m.sizeQty < 100000 && m.price > 0 && m.price < 500;
    let saved = 0;
    for (const it of Array.isArray(body?.items) ? body.items.slice(0, 50) : []) {
      // (jusqu'à 3 formats par bannière : 18 produits au plus par ingrédient)
      if (typeof it?.ingredient !== "string") continue;
      const exists = await env.DB.prepare("SELECT 1 FROM ingredients WHERE name = ?").bind(it.ingredient).first();
      if (!exists) continue;
      // Historique (facultatif) : prix régulier, plus bas prix de l'année et type de rabais, validés
      const price = (x: unknown) => (typeof x === "number" && x > 0 && x < 1000 ? x : null);
      const matches = (Array.isArray(it.matches) ? it.matches : []).filter(ok).slice(0, 18).map((m: any): StoreMatch => ({
        store: m.store, productId: m.productId, productName: m.productName, sizeQty: m.sizeQty, sizeUnit: m.sizeUnit, price: m.price, discounted: !!m.discounted,
        ...("regularPrice" in m ? { regularPrice: price(m.regularPrice), lowPrice: price(m.lowPrice), deal: ["vrai", "plancher", "faux"].includes(m.deal) ? m.deal : null } : {}),
      }));
      await savePrices(env, it.ingredient, matches);
      saved += matches.length;
    }
    return json(env, { saved });
  }
  // 2 tâches : réponse rapide. ?kind=tag_macros : seulement ce type de tâche
  if (path === "/admin/run") return json(env, { done: await runJobs(env, 40, 2, new URL(req.url).searchParams.get("kind") ?? undefined) });
  if (path === "/admin/refresh-prices") { await enqueue(env, "refresh_prices", { offset: 0 }); return json(env, { queued: true }); }
  // Essai d'une photo libre pour une recette, sans rien enregistrer
  const tryPhoto = path.match(/^\/admin\/photo-libre\/(.+)$/);
  if (tryPhoto) {
    const r = await env.DB.prepare("SELECT name, image_prompt FROM recipes WHERE id = ?").bind(decodeURIComponent(tryPhoto[1])).first<{ name: string; image_prompt: string | null }>();
    if (!r) return json(env, { ok: false }, 404);
    const log: unknown[] = [];
    const found = await findFreePhoto(env, r.name, r.image_prompt, log);
    return json(env, { name: r.name, found: found ? found.credit : null, log });
  }
  const regen = path.match(/^\/admin\/regen\/(.+)$/);
  if (regen) { await enqueue(env, "gen_image", { recipeId: decodeURIComponent(regen[1]) }); return back(); }
  // Regénère les photos manquantes (ex. après un changement de stockage).
  if (path === "/admin/images-backfill") {
    const rows = await env.DB.prepare("SELECT id FROM recipes WHERE image_key IS NULL AND status = 'active'").all<{ id: string }>();
    for (const r of rows.results) await enqueue(env, "gen_image", { recipeId: r.id });
    return json(env, { queued: rows.results.length });
  }
  const toggle = path.match(/^\/admin\/toggle\/(.+)$/);
  if (toggle) {
    await env.DB.prepare("UPDATE recipes SET status = CASE status WHEN 'active' THEN 'rejected' ELSE 'active' END WHERE id = ?")
      .bind(decodeURIComponent(toggle[1])).run();
    return back();
  }
  return new Response("Introuvable", { status: 404 });
}

const app = {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(env) });

    try {
      if (path === "/api/plan/edit" && req.method === "POST") return await handlePlan(req, env, "edit");
      if (path === "/api/plan/alternatives" && req.method === "POST") return await handlePlan(req, env, "alternatives");
      if (path === "/api/plan" && req.method === "POST") return await handlePlan(req, env);
      if (path === "/api/plan/minimum" && req.method === "POST") return await handleMinimum(req, env);
      // Section Recettes
      if (path.startsWith("/api/section")) return await handleSection(req, env, path);
      // Prix d'un ingrédient saisi à la main, par épicerie
      if (path === "/api/prix-ingredient" && req.method === "GET") {
        const ip = req.headers.get("CF-Connecting-IP") ?? "inconnu";
        const res = await lookupIngredientPrice(env, url.searchParams.get("q") ?? "", () => underLimit(env, ip, "prix", 40));
        return json(env, res, res.ok ? 200 : 400);
      }
      if (path === "/api/health") return json(env, { ok: true });
      if (path.startsWith("/img/")) return await handleImage(decodeURIComponent(path.slice(5)), env);
      if (path.startsWith("/admin/")) return await handleAdmin(req, env, path);
      return json(env, { ok: false, message: "Introuvable" }, 404);
    } catch (e) {
      console.error(e);
      return json(env, { ok: false, reason: "invalid", message: "Erreur du serveur. Réessayez dans un instant." }, 500);
    }
  },

  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (event.cron === "0 9 * * 4") {
      // Jeudi matin : les nouvelles circulaires sont en ligne.
      ctx.waitUntil(enqueue(env, "refresh_prices", { offset: 0 }).then(() => cleanup(env)));
      return;
    }
    // Photos à part : elles ne doivent pas attendre que toutes les recettes soient écrites.
    // Photos en même temps que le reste (une partie du budget leur est réservée).
    const budget = Number(env.JOB_BUDGET) || 40;
    const parallel = Number(env.JOB_PARALLEL) || 1;
    ctx.waitUntil(Promise.all([runJobs(env, Math.min(180, Math.max(9, Math.round(budget / 4))), 60, "gen_image"), runJobs(env, budget, Infinity, undefined, parallel)]));
    // Une fois par jour (vers 4 h au Québec) : effacer les compteurs anti-abus de la veille,
    // comme l'annonce la politique de confidentialité.
    const t = new Date(event.scheduledTime);
    if (t.getUTCHours() === 8 && t.getUTCMinutes() < 10) ctx.waitUntil(Promise.all([cleanup(env), replenishBreakfasts(env)]));
  },
} satisfies ExportedHandler<Env>;

/** Aperçus locaux du site (localhost) : autorisés en plus de mongusto.ca, pour tester avant une mise en ligne. */
function allowLocalPreview(req: Request, res: Response): Response {
  const origin = req.headers.get("Origin") ?? "";
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return res;
  const out = new Response(res.body, res);
  out.headers.set("Access-Control-Allow-Origin", origin);
  out.headers.append("Vary", "Origin");
  return out;
}

export default {
  ...app,
  async fetch(req: Request, env: Env): Promise<Response> {
    return allowLocalPreview(req, await app.fetch(req, env));
  },
} satisfies ExportedHandler<Env>;
