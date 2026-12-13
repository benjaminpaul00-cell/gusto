// Tâches d'arrière-plan, exécutées par les déclencheurs Cron (voir wrangler.toml).
// Chaque exécution traite des tâches dans la limite de sous-requêtes (JOB_BUDGET : 40 au forfait gratuit, plus au forfait payant)
// et s'arrête après 8 minutes pour ne jamais chevaucher le passage suivant (toutes les 10 minutes).

import { breakfastFamilies, breakfastFamily, breakfastKind } from "./breakfast";
import { hasMeat } from "./meat";
import { CUISINES, DIETS, MEALS, type Unit } from "../../shared/options";
import { AllProvidersFailed, generateImage, generateJson, imagePrompt } from "./ai";
import { computeStyles, enqueue, now, type Env } from "./db";
import { analyzeHistory, getHistory, getProduct, isFree, matchIngredient, withHistory, type PriceInsight, type StoreMatch } from "./epiceries";
import { findFreePhoto } from "./freePhoto";
import { deleteImage, putImage } from "./images";

const UNITS: Unit[] = ["g", "ml", "unite"];
const label = (list: readonly { id: string; label: string }[], id: string) => list.find((x) => x.id === id)?.label ?? id;
const slug = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
// Au Québec : déjeuner = matin, dîner = midi, souper = soir.
// Précisions envoyées à l'IA pour certaines cuisines
const CUISINE_HINT: Record<string, string> = {
  mexicaine: "Mexique, Guatemala, Salvador et le reste de l'Amérique centrale",
  venezuelienne: "Venezuela",
  colombienne: "Colombie",
  peruvienne: "Pérou",
  dominicaine: "République dominicaine",
};

const MEAL_HINT: Record<string, string> = {
  dejeuner: "déjeuner, c'est-à-dire le repas du MATIN au Québec : œufs, crêpes, gruau, pain doré, sandwichs-déjeuner, bols du matin, ou les plats du matin de cette cuisine",
  diner: "dîner, c'est-à-dire le repas du MIDI au Québec : plat principal complet du midi (soupe-repas, salade-repas, sandwich garni, bol, plat chaud)",
  souper: "souper, c'est-à-dire le repas du SOIR : plat principal complet et nourrissant",
};
const canon = (s: string) => s.toLowerCase().trim().replace(/\s+/g, " ");
const capitalize = (s: string) => { const t = s.trim().replace(/\s+/g, " "); return t.charAt(0).toUpperCase() + t.slice(1); };
// Desserts et boissons : refusés pour le dîner et le souper.
const NOT_A_MEAL = /\b(tarte (au sucre|aux? (fraises?|bananes?|pommes?|bleuets?|citron|pacanes?|framboises?))|g[aâ]teau|pouding|biscuits?|muffins?|riz au lait|cr[eè]me (br[uû]l[ée]e|glac[ée]e|caramel)|sorbet|brownies?|beignes?|carr[ée]s aux dattes|mousse au chocolat|flan|smoothie|limonade)\b/i;
/** Texte d'affichage de secours : « 500 g de poulet », « 2 oignon ». */
const displayOf = (i: { name: string; qty: number; unit: Unit }) => {
  const q = Math.round(i.qty * 100) / 100;
  if (i.unit === "unite") return `${q} ${i.name}`;
  return `${q} ${i.unit} ${/^[aeiouyhéèêàâîôû]/i.test(i.name) ? "d'" : "de "}${i.name}`;
};

// ---------- Validation des réponses de l'IA ----------

interface AiIngredient { name: string; qty: number; unit: Unit; display: string }
interface AiRecipe {
  name: string; gourmand: boolean; diets: string[]; servings: number;
  ingredients: AiIngredient[]; steps: string[]; kcal: number; protein: number; dish_en: string;
}
const isIngredient = (i: any): i is AiIngredient =>
  i && typeof i.name === "string" && typeof i.qty === "number" && i.qty > 0 && UNITS.includes(i.unit);
const isRecipes = (x: any): x is { recipes: AiRecipe[] } =>
  Array.isArray(x?.recipes) &&
  x.recipes.every((r: any) =>
    typeof r.name === "string" && Array.isArray(r.ingredients) && r.ingredients.length > 0 && r.ingredients.every(isIngredient) &&
    Array.isArray(r.steps) && typeof r.kcal === "number" && typeof r.protein === "number");

interface AiIngredientInfo {
  section: string; pantry: boolean; unitWeightG: number | null; searchTerms: string[]; categories?: number[];
  homemade: { yieldQty: number; yieldUnit: Unit; ingredients: AiIngredient[]; steps: string[] } | null;
  specialty: { where: string; priceMax: number; sizeQty: number; sizeUnit: Unit } | null;
}
const isInfo = (x: any): x is AiIngredientInfo =>
  typeof x?.section === "string" && typeof x?.pantry === "boolean" && Array.isArray(x?.searchTerms) &&
  (x.homemade === null || (Array.isArray(x.homemade?.ingredients) && x.homemade.ingredients.every(isIngredient) && UNITS.includes(x.homemade.yieldUnit))) &&
  (x.specialty === null || (typeof x.specialty?.priceMax === "number" && UNITS.includes(x.specialty.sizeUnit)));

// Catégories alimentaires d'épiceries.ca (endpoint=categories), pour cibler la recherche de produits.
const EP_CATEGORIES = "1 Légumes, 2 Fruits, 3 Salades préemballées, 4 Fines herbes, 5 Légumes précoupés, 6 Fruits séchés et noix, 7 Lait, 8 Crème, 9 Oeufs, 10 Beurre, 11 Fromage, 12 Yogourt, 14 Crème sure, 15 Produits laitiers sans lactose, 16 Poulet et dinde, 17 Boeuf, 18 Saucisses, 19 Bacon, 20 Porc et jambon, 21 Substituts de viande, 22 Poisson et fruits de mer, 23 Autres viandes, 25 Pâtes et nouilles, 26 Riz et couscous, 27 Haricots secs, lentilles et pois, 28 Céréales et déjeuner, 29 Aliments en conserve, 30 Articles de cuisson (farine, sucre, levure), 32 Miels, sirops et tartinades, 33 Huile et vinaigre, 34 Condiments et sauces, 35 Épices et assaisonnements, 44 Pain, 46 Petits pains, 51 Pains plats et tortillas, 53 Fruits et légumes surgelés, 54 Viande et poisson surgelés, 62 Soupes et bouillons";

// Définitions des restrictions, pour que l'IA les applique de la même façon partout.
const DIET_RULES = `Définitions des restrictions : vegetarien = ni viande, ni volaille, ni poisson, ni fruits de mer, ni bouillon de viande ;
sans_gluten = aucun blé, orge, seigle, épeautre, ni produit qui en contient (pâtes, pain, farine de blé, sauce soya ordinaire, chapelure) ;
sans_noix = aucune noix ni arachide, ni beurre ou huile de noix ;
sans_lactose = aucun lait, crème, beurre, fromage, yogourt ni autre produit laitier (les boissons végétales sont permises) ;
diabetique = convient à une personne diabétique : aucun sucre ni sirop ajouté en quantité notable, glucides modérés (environ 60 g ou moins par portion), féculents en portion raisonnable, de préférence avec des fibres et des protéines.`;

// ---------- Tâches ----------

// Au plus 4 recettes par demande : les quotas gratuits limitent les jetons par minute.
const RECIPES_PER_CALL = 4;

// Au plus un lot par jour, sans modifier les recettes internationales existantes.
export async function replenishBreakfasts(env: Env) {
  const rows = await env.DB.prepare("SELECT name, cuisine, ingredients FROM recipes WHERE meal = 'dejeuner' AND status = 'active'")
    .all<{ name: string; cuisine: string; ingredients: string }>();
  const names = new Set<string>();
  const covered = new Set<string>();
  for (const row of rows.results) {
    const ingredients = JSON.parse(row.ingredients);
    if (!hasMeat(ingredients) && breakfastKind({ cuisine: row.cuisine, name: row.name, ingredients }) === "traditional") {
      names.add(canon(row.name));
      covered.add(breakfastFamily(row.name)!);
    }
  }
  const missing = breakfastFamilies.filter(f => !covered.has(f)).slice(0, 4);
  if (names.size >= 14 && !missing.length) return;
  const payload = JSON.stringify({ cuisine: "quebecoise", meal: "dejeuner", count: missing.length || Math.min(4, 14 - names.size), traditional: true, missing });
  const time = now();
  await env.DB.prepare(`INSERT INTO jobs (kind, payload, run_after, created_at)
    SELECT 'gen_recipes', ?, ?, ? WHERE NOT EXISTS (
      SELECT 1 FROM jobs WHERE kind = 'gen_recipes' AND json_extract(payload, '$.traditional') = 1
      AND (status = 'queued' OR created_at > ?))`).bind(payload, time, time, time - 86400000).run();
}

async function genRecipes(env: Env, job: { cuisine: string; meal: string; count: number; traditional?: boolean; missing?: string[] }) {
  const p = { ...job, count: Math.min(job.count, RECIPES_PER_CALL) };
  // Noms déjà utilisés pour cette cuisine, tous repas confondus, pour éviter les doublons
  const existing = await env.DB.prepare("SELECT name FROM recipes WHERE cuisine = ?").bind(p.cuisine).all<{ name: string }>();
  const avoid = existing.results.map((r) => r.name).slice(-120).join("; ") || "aucune";

  const prompt = `Tu es un chef de grand talent qui crée des recettes pour des familles au Québec.
Crée ${p.count} recettes de cuisine ${label(CUISINES, p.cuisine)}${CUISINE_HINT[p.cuisine] ? ` (${CUISINE_HINT[p.cuisine]})` : ""} pour le ${MEAL_HINT[p.meal] ?? p.meal}.
${p.meal === "dejeuner" ? "La viande est facultative. Préserve les traditions du matin de cette cuisine. Jamais de volaille, viande ou poisson dans un gruau, yogourt ou smoothie." : ""}
${p.traditional ? "Déjeuners du quotidien au Québec, simples, sans fusion ni revisite gastronomique, sans viande, volaille, poisson ni fruits de mer. Commence le titre par le plat principal. Exemples : Rôties au beurre d’arachide et banane, Smoothie aux fraises, Œufs brouillés et pain grillé, Muffins aux bleuets. Varie les familles et nomme-les dans le titre : gruaux aux fruits, smoothies protéinés complets, yogourts aux fruits et granola, œufs, omelettes, rôties, crêpes, gaufres, muffins, bagels, céréales, poudings de chia." : ""}
${p.missing?.length ? "Priorité absolue, une recette pour chacune de ces familles manquantes : " + p.missing.join(", ") : ""}
${p.traditional ? "Des ingrédients courants et des préparations familiales simples." : "Niveau attendu : qualité restaurant, inspirée des plats emblématiques et des techniques des chefs les plus réputés de cette cuisine (assaisonnement juste, cuissons précises, textures et garnitures soignées, une touche qui fait la différence), mais réalisable à la maison avec un budget familial."} Écris tout dans tes propres mots.
Ne nomme jamais de chef, de restaurant ni de livre, et ne dis pas que la recette vient d'un chef.
Règles :
- Chaque recette est un REPAS COMPLET qui nourrit 4 personnes. Jamais de dessert, de boisson seule (sauf smoothie-repas au déjeuner), de sauce ou d'accompagnement seul.
- "name" : nom du plat en français, avec une majuscule initiale (ex. « Poulet au beurre », « Soupe aux pois »).
- Les ${p.count} recettes doivent être toutes différentes les unes des autres.
- Ingrédients faciles à trouver dans les épiceries québécoises (Maxi, IGA, Metro, Super C), sauf si un ingrédient est essentiel à l'authenticité.
- Recettes variées : certaines riches en protéines, certaines légères, certaines réconfortantes.
- Portions pour 4 personnes. ${p.traditional ? "Entre 3 et 8 ingrédients courants, sans garnitures superflues." : "Entre 6 et 12 ingrédients par recette (garde-manger compris : huile, sel, épices)."}
- Entre ${p.traditional ? "3 et 6" : "5 et 8"} étapes détaillées et précises (températures, durées, gestes), en français québécois standard.
- "name" de chaque ingrédient : nom générique au singulier, en minuscules, sans marque ni quantité (ex. « oignon jaune », « poitrine de poulet », « riz basmati »).
- "unit" : uniquement "g", "ml" ou "unite".
- "display" : obligatoire, la quantité telle qu'on l'écrit dans une recette (ex. « 2 gousses d'ail », « 500 g de bœuf haché »).
- "kcal" et "protein" : estimation par portion.
- "gourmand" : true si c'est un plat riche et réconfortant.
- "diets" : sous-ensemble de ${JSON.stringify(DIETS.map((d) => d.id))} qui s'appliquent vraiment. ${DIET_RULES}
- "dish_en" : courte description du plat en anglais, pour générer une photo.
- N'utilise pas ces recettes déjà existantes : ${avoid}.
Réponds uniquement en JSON :
{"recipes":[{"name":"","gourmand":false,"diets":[],"servings":4,"ingredients":[{"name":"","qty":0,"unit":"g","display":"500 g de poitrine de poulet"}],"steps":[""],"kcal":0,"protein":0,"dish_en":""}]}`;

  const out = await generateJson(env, prompt, isRecipes);
  const seen = new Set(existing.results.map((r) => canon(r.name)));
  for (const raw of out.recipes) {
    const r = { ...raw, name: capitalize(raw.name) };
    if (p.meal !== "dejeuner" && NOT_A_MEAL.test(r.name)) continue; // dessert : refusé
    if (p.meal === "dejeuner") {
      const kind = breakfastKind({ ...r, cuisine: p.cuisine });
      if (kind === "incompatible" || (p.traditional && (kind !== "traditional" || hasMeat(r.ingredients)))) continue;
    }
    if (seen.has(canon(r.name))) continue; // doublon
    if (r.ingredients.length < (p.traditional ? 3 : 5) || r.steps.length < (p.traditional ? 3 : 4)) continue;
    seen.add(canon(r.name));
    await saveRecipe(env, r, p.cuisine, p.meal);
  }
  // Le reste du lot est remis en file
  if (job.count > p.count) await enqueue(env, "gen_recipes", { ...job, count: job.count - p.count });
}

/** Enregistre une recette, ajoute ses nouveaux ingrédients et met sa photo en file. */
async function saveRecipe(env: Env, r: AiRecipe, cuisine: string, meal: string) {
  {
    const id = `${slug(r.name)}-${crypto.randomUUID().slice(0, 6)}`;
    const ingredients = r.ingredients.map((i) => {
      const name = canon(i.name);
      return { ...i, name, display: typeof i.display === "string" && i.display.trim() ? i.display.trim() : displayOf({ ...i, name }) };
    });
    await env.DB.prepare(
      `INSERT INTO recipes (id, name, cuisine, meal, styles, diets, servings, ingredients, steps, kcal, protein, image_prompt, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id, r.name, cuisine, meal,
        JSON.stringify(computeStyles(r.kcal, r.protein, !!r.gourmand)),
        JSON.stringify((r.diets ?? []).filter((d) => DIETS.some((x) => x.id === d))),
        r.servings || 4, JSON.stringify(ingredients), JSON.stringify(r.steps), r.kcal, r.protein,
        imagePrompt(r.dish_en || r.name, label(CUISINES, cuisine)), now(),
      )
      .run();
    for (const i of ingredients) await ensureIngredient(env, i.name);
    await enqueue(env, "gen_image", { recipeId: id });
    await enqueue(env, "tag_macros", { ids: [id] }); // glucides et lipides (diète par macros)
  }
}

/** Recette d'un recueil fourni (scripts/lire-recueil.mjs), mise au format de Gusto par l'IA. */
export interface BookRecipe { name: string; cuisine: string; meal: string; servings: number; ingredients: string[]; steps: string }

async function importRecipes(env: Env, p: { recipes: BookRecipe[] }) {
  const prompt = `Tu reçois ${p.recipes.length} recette(s) d'un recueil, à mettre au format d'une application de menus au Québec.
Pour chaque recette, dans le même ordre :
- "name" : garde le nom du plat, avec une majuscule initiale. Retire un suffixe de pays (« - Mexique ») et toute mention de chef.
- "ingredients" : reprends TOUS les ingrédients et leurs quantités, pour ${"le nombre de portions indiqué"}.
  "name" : nom générique au singulier, en minuscules, sans quantité, sans préparation (ex. « 150 g d'oignon haché » → « oignon jaune » ; « 450 g de bœuf haché » → « bœuf haché » ; « 2 g de sel fin, facultatif » → « sel »).
  "unit" : uniquement "g", "ml" ou "unite" (convertis : 1 c. à soupe = 15 ml, 1 c. à thé = 5 ml, 1 tasse = 250 ml ; « 1 oignon » → 1 unite).
  "display" : la ligne telle qu'elle s'affiche dans la recette (ex. « 150 g d'oignon haché »).
  Ingrédient utilisé dans les étapes mais absent de la liste : ajoute-le.
- "steps" : 4 à 8 étapes claires et précises (températures, durées, gestes), RÉÉCRITES dans tes propres mots, sans numéro au début.
  Corrige les incohérences (ex. une étape qui parle de viande alors que la recette n'en contient pas, un ingrédient nommé autrement que dans la liste).
  Ne nomme jamais de chef, de restaurant, de site ni de livre.
- "kcal" et "protein" : estimation par portion. "gourmand" : true si c'est un plat riche et réconfortant.
- "diets" : sous-ensemble de ${JSON.stringify(DIETS.map((d) => d.id))} qui s'appliquent vraiment. ${DIET_RULES}
- "dish_en" : courte description du plat en anglais, pour générer une photo.
Recettes :
${JSON.stringify(p.recipes.map((r) => ({ name: r.name, servings: r.servings, ingredients: r.ingredients, steps: r.steps })))}
Réponds uniquement en JSON :
{"recipes":[{"name":"","gourmand":false,"diets":[],"servings":4,"ingredients":[{"name":"","qty":0,"unit":"g","display":""}],"steps":[""],"kcal":0,"protein":0,"dish_en":""}]}`;

  const out = await generateJson(env, prompt, (x: any): x is { recipes: AiRecipe[] } => isRecipes(x) && x.recipes.length === p.recipes.length);
  for (let i = 0; i < p.recipes.length; i++) {
    const src = p.recipes[i];
    const r = { ...out.recipes[i], name: capitalize(out.recipes[i].name || src.name), servings: src.servings || 4 };
    if (r.ingredients.length < 3 || r.steps.length < 2) continue;
    // Même plat déjà généré par l'IA : la version du recueil le remplace
    const dups = await env.DB.prepare("SELECT id, image_key FROM recipes WHERE cuisine = ? AND lower(name) = ?").bind(src.cuisine, canon(r.name)).all<{ id: string; image_key: string | null }>();
    for (const d of dups.results) {
      await env.DB.prepare("DELETE FROM recipes WHERE id = ?").bind(d.id).run();
      if (d.image_key) await deleteImage(env, d.image_key);
    }
    await saveRecipe(env, r, src.cuisine, src.meal);
  }
}

/** Ajoute les restrictions « sans lactose » et « diabétique » aux recettes existantes (lot de recettes). */
const NEW_DIETS = ["sans_lactose", "diabetique"];
async function tagDiets(env: Env, p: { ids: string[] }) {
  const rows = await env.DB.prepare(`SELECT id, name, ingredients, kcal, diets FROM recipes WHERE id IN (${p.ids.map(() => "?").join(",")})`)
    .bind(...p.ids).all<{ id: string; name: string; ingredients: string; kcal: number; diets: string }>();
  if (!rows.results.length) return;
  const list = rows.results.map((r) => ({
    id: r.id, name: r.name, kcal: r.kcal,
    ingredients: (JSON.parse(r.ingredients) as { name: string; qty: number; unit: string; display?: string }[]).map((i) => i.display ?? `${i.qty} ${i.unit} ${i.name}`),
  }));
  const prompt = `Pour chaque recette (pour 4 portions), indique si elle est « sans_lactose » et si elle convient à une personne « diabetique ».
${DIET_RULES}
Sois prudent : en cas de doute, réponds false.
Recettes : ${JSON.stringify(list)}
Réponds uniquement en JSON : {"recipes":[{"id":"","sans_lactose":false,"diabetique":false}]}`;
  const out = await generateJson(env, prompt, (x: any): x is { recipes: { id: string; sans_lactose: boolean; diabetique: boolean }[] } =>
    Array.isArray(x?.recipes) && x.recipes.every((r: any) => typeof r?.id === "string" && typeof r.sans_lactose === "boolean" && typeof r.diabetique === "boolean"));
  const stmts = [];
  for (const r of rows.results) {
    const a = out.recipes.find((x) => x.id === r.id);
    if (!a) continue;
    const diets = (JSON.parse(r.diets) as string[]).filter((d) => !NEW_DIETS.includes(d));
    if (a.sans_lactose) diets.push("sans_lactose");
    if (a.diabetique) diets.push("diabetique");
    stmts.push(env.DB.prepare("UPDATE recipes SET diets = ? WHERE id = ?").bind(JSON.stringify(diets), r.id));
  }
  if (stmts.length) await env.DB.batch(stmts);
}

/** Met en file le classement de toutes les recettes (par lots de 12). */
// ---------- Glucides et lipides (diète par macros) ----------

/**
 * Estime les glucides et les lipides par portion. Les calories et les protéines déjà connues restent la référence :
 * l'estimation est ajustée pour que 4 × protéines + 4 × glucides + 9 × lipides ≈ calories.
 */
async function tagMacros(env: Env, p: { ids: string[] }) {
  const rows = await env.DB.prepare(`SELECT id, name, servings, ingredients, kcal, protein FROM recipes WHERE id IN (${p.ids.map(() => "?").join(",")})`)
    .bind(...p.ids).all<{ id: string; name: string; servings: number; ingredients: string; kcal: number; protein: number }>();
  if (!rows.results.length) return;
  const list = rows.results.map((r) => ({
    id: r.id, name: r.name, portions: r.servings, kcal_par_portion: r.kcal, proteines_g_par_portion: r.protein,
    ingredients: (JSON.parse(r.ingredients) as { name: string; qty: number; unit: string; display?: string }[]).map((i) => i.display ?? `${i.qty} ${i.unit} ${i.name}`),
  }));
  const prompt = `Tu es nutritionniste. Pour chaque recette, estime les GLUCIDES et les LIPIDES en grammes PAR PORTION,
d'après les ingrédients et les quantités (pour le nombre de portions indiqué). Les calories et les protéines par portion sont fournies :
reste cohérent avec elles (4 kcal par gramme de protéines ou de glucides, 9 kcal par gramme de lipides).
Recettes : ${JSON.stringify(list)}
Réponds uniquement en JSON : {"recipes":[{"id":"","glucides_g":0,"lipides_g":0}]}`;
  const out = await generateJson(env, prompt, (x: any): x is { recipes: { id: string; glucides_g: number; lipides_g: number }[] } =>
    Array.isArray(x?.recipes) && x.recipes.every((r: any) => typeof r?.id === "string" && Number(r.glucides_g) >= 0 && Number(r.lipides_g) >= 0));
  const stmts = [];
  for (const r of rows.results) {
    const a = out.recipes.find((x) => x.id === r.id);
    if (!a) continue;
    const { carbs, fat } = fitMacros(r.kcal, r.protein, Number(a.glucides_g), Number(a.lipides_g));
    stmts.push(env.DB.prepare("UPDATE recipes SET carbs = ?, fat = ? WHERE id = ?").bind(carbs, fat, r.id));
  }
  if (stmts.length) await env.DB.batch(stmts);
}

/** Ajuste glucides et lipides pour que les calories des trois macros égalent celles de la recette. */
export function fitMacros(kcal: number, protein: number, carbs: number, fat: number) {
  const rest = Math.max(0, kcal - 4 * protein); // calories qui viennent des glucides et des lipides
  const est = 4 * carbs + 9 * fat;
  // Estimation vide : répartition courante d'un repas (55 % des calories restantes en glucides, 45 % en lipides)
  const k = est > 0 ? rest / est : 0;
  const c = est > 0 ? carbs * k : (rest * 0.55) / 4;
  const f = est > 0 ? fat * k : (rest * 0.45) / 9;
  return { carbs: Math.round(c), fat: Math.round(f) };
}

/** Met en file l'estimation des macros des recettes qui n'en ont pas encore (par paquets de 12). */
export async function enqueueMacroTagging(env: Env) {
  const rows = await env.DB.prepare("SELECT id FROM recipes WHERE carbs IS NULL OR fat IS NULL ORDER BY created_at").all<{ id: string }>();
  let jobs = 0;
  for (let i = 0; i < rows.results.length; i += 12) { await enqueue(env, "tag_macros", { ids: rows.results.slice(i, i + 12).map((r) => r.id) }); jobs++; }
  return { recipes: rows.results.length, jobs };
}

export async function enqueueDietTagging(env: Env) {
  const rows = await env.DB.prepare("SELECT id FROM recipes ORDER BY created_at").all<{ id: string }>();
  let jobs = 0;
  for (let i = 0; i < rows.results.length; i += 12) { await enqueue(env, "tag_diets", { ids: rows.results.slice(i, i + 12).map((r) => r.id) }); jobs++; }
  return { recipes: rows.results.length, jobs };
}

export async function ensureIngredient(env: Env, name: string) {
  const res = await env.DB.prepare("INSERT OR IGNORE INTO ingredients (name, updated_at) VALUES (?, ?)").bind(name, now()).run();
  if (res.meta.changes > 0) await enqueue(env, "resolve_ingredient", { name });
}

async function resolveIngredient(env: Env, p: { name: string }) {
  const prompt = `Ingrédient de recette : « ${p.name} ». Contexte : épiceries au Québec (Maxi, IGA, Metro, Super C, Provigo, Walmart).
Réponds uniquement en JSON avec :
- "section" : rayon d'épicerie en français (ex. « Fruits et légumes », « Viandes », « Produits laitiers », « Épicerie », « Surgelés », « Boulangerie », « Épices et condiments »).
- "pantry" : true si c'est un produit de garde-manger qu'on a souvent déjà (sel, poivre, huile, épices séchées, farine, sucre, vinaigre).
- "unitWeightG" : poids moyen en grammes d'une unité (ex. 1 oignon ≈ 150), ou null si ça ne s'applique pas.
- Vocabulaire des emballages AU QUÉBEC : lime (pas « citron vert »), morue (pas « cabillaud »), lentilles rouges (pas « corail »), boisson d'amande (pas « lait d'amande »), tomates entières ou en dés (pas « tomates pelées »), levure instantanée ou traditionnelle, coriandre fraîche, échalote française.
- "searchTerms" : 1 à 3 termes PRÉCIS, tels qu'écrits sur l'emballage en épicerie québécoise, du plus précis au plus général (ex. lait → « lait 2 % », « lait » ; sel → « sel de table », « sel » ; beurre → « beurre salé », « beurre » ; « oignons jaunes » ; « poitrines de poulet »).
- "categories" : 1 ou 2 numéros de catégorie où trouver le produit NATURE (pas un produit transformé), parmi : ${EP_CATEGORIES}. Ex. bleuets → [2, 53], œufs → [9], cheddar → [11].
- "homemade" : si l'ingrédient peut être absent des grandes épiceries mais se fait facilement à la maison avec des ingrédients courants, la sous-recette ; sinon null.
- "specialty" : s'il peut être absent des grandes épiceries et ne se fait pas à la maison, où le trouver (type de commerce, ex. « épicerie haïtienne ») et une estimation PRUDENTE du prix maximal d'un format courant ; sinon null.
Format : {"section":"","pantry":false,"unitWeightG":null,"searchTerms":[""],"categories":[1],"homemade":{"yieldQty":250,"yieldUnit":"ml","ingredients":[{"name":"","qty":0,"unit":"g","display":""}],"steps":[""]},"specialty":{"where":"","priceMax":0,"sizeQty":0,"sizeUnit":"g"}}`;

  const info = await generateJson(env, prompt, isInfo);
  const cats = (Array.isArray(info.categories) ? info.categories : []).filter((c) => Number.isInteger(c) && c > 0 && c < 100).slice(0, 2);
  const homemade = info.homemade ? { ...info.homemade, ingredients: info.homemade.ingredients.map((i) => ({ ...i, name: canon(i.name) })) } : null;

  await env.DB.prepare(
    "UPDATE ingredients SET section = ?, pantry = ?, unit_weight_g = ?, search_terms = ?, categories = ?, homemade = ?, specialty = ?, status = 'resolved', updated_at = ? WHERE name = ?",
  )
    .bind(info.section, info.pantry ? 1 : 0, info.unitWeightG, JSON.stringify(info.searchTerms), JSON.stringify(cats),
      homemade ? JSON.stringify(homemade) : null, info.specialty ? JSON.stringify(info.specialty) : null, now(), p.name)
    .run();

  if (homemade) for (const i of homemade.ingredients) await ensureIngredient(env, i.name);

  // Prix : tentés ici, mais épiceries.ca bloque souvent les serveurs Cloudflare (captcha).
  // Dans ce cas, les prix arrivent par scripts/prix.mjs, lancé depuis un ordinateur (POST /admin/prices).
  try {
    if (isFree(p.name)) return;
    const matches = await withHistory(await matchIngredient([...info.searchTerms, p.name], cats));
    await savePrices(env, p.name, matches);
  } catch {
    /* prix récupérés plus tard depuis un ordinateur */
  }
}

/** Enregistre les produits trouvés pour un ingrédient et note la date de vérification. */
export async function savePrices(env: Env, ingredient: string, matches: StoreMatch[]) {
  const t = now();
  // Introuvable : une seule fois, on demande à l'IA d'autres termes de recherche
  if (!matches.length && !isFree(ingredient)) {
    const row = await env.DB.prepare("SELECT terms_retried FROM ingredients WHERE name = ?").bind(ingredient).first<{ terms_retried: number | null }>();
    if (row && !row.terms_retried) {
      await env.DB.prepare("UPDATE ingredients SET terms_retried = 1 WHERE name = ?").bind(ingredient).run();
      await enqueue(env, "retry_terms", { name: ingredient });
    }
  }
  const stmts = matches.map((m) =>
    env.DB.prepare(
      `INSERT INTO store_products (ingredient, store, product_id, product_name, size_qty, size_unit, price, regular_price, discounted, updated_at, low_price, deal, history_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(ingredient, store, product_id) DO UPDATE SET product_name = excluded.product_name,
         size_qty = excluded.size_qty, size_unit = excluded.size_unit, price = excluded.price, discounted = excluded.discounted,
         regular_price = excluded.regular_price, low_price = excluded.low_price, deal = excluded.deal, history_at = excluded.history_at,
         updated_at = excluded.updated_at`,
    )
      // Prix régulier : celui de l'historique (withHistory). Inconnu : le prix actuel, sans majoration inventée.
      .bind(ingredient, m.store, m.productId, m.productName, m.sizeQty, m.sizeUnit, m.price, Math.max(m.price, m.regularPrice ?? m.price),
        m.discounted ? 1 : 0, t, m.lowPrice ?? null, m.deal ?? null, m.regularPrice !== undefined ? t : null),
  );
  // Nouvelle liste complète : les anciens produits (peut-être mal choisis) sont remplacés.
  if (matches.length) stmts.unshift(env.DB.prepare("DELETE FROM store_products WHERE ingredient = ?").bind(ingredient));
  stmts.push(env.DB.prepare("UPDATE ingredients SET prices_checked_at = ? WHERE name = ?").bind(t, ingredient));
  await env.DB.batch(stmts);
}

/** Ingrédient introuvable sous ses termes : d'autres termes et catégories, puis nouvelle recherche de prix. */
async function retryTerms(env: Env, p: { name: string }) {
  const row = await env.DB.prepare("SELECT search_terms FROM ingredients WHERE name = ?").bind(p.name).first<{ search_terms: string | null }>();
  if (!row) return;
  const prompt = `Ingrédient de recette : « ${p.name} ». Introuvable dans les épiceries québécoises (Maxi, IGA, Metro, Super C, Provigo, Walmart) avec ces termes : ${row.search_terms}.
Propose 3 AUTRES termes, tels qu'écrits sur les emballages au Québec, du plus précis au plus général, ou un produit équivalent courant (ex. citron vert → « limes » ; cabillaud → « filets de morue » ; lentilles corail → « lentilles rouges » ; lait d'amande → « boisson d'amande »).
Et 1 ou 2 numéros de catégorie parmi : ${EP_CATEGORIES}.
Réponds uniquement en JSON : {"searchTerms":["","",""],"categories":[1]}`;
  const out = await generateJson(env, prompt, (x: any): x is { searchTerms: string[]; categories: number[] } =>
    Array.isArray(x?.searchTerms) && x.searchTerms.every((t: any) => typeof t === "string") && Array.isArray(x?.categories));
  const cats = out.categories.filter((c) => Number.isInteger(c) && c > 0 && c < 100).slice(0, 2);
  await env.DB.prepare("UPDATE ingredients SET search_terms = ?, categories = ?, prices_checked_at = NULL WHERE name = ?")
    .bind(JSON.stringify(out.searchTerms.slice(0, 3)), JSON.stringify(cats), p.name).run();
}

async function genImage(env: Env, p: { recipeId: string }) {
  const r = await env.DB.prepare("SELECT image_prompt, name FROM recipes WHERE id = ?").bind(p.recipeId).first<{ image_prompt: string; name: string }>();
  if (!r) return;
  // D'abord une vraie photo libre de droits du plat, vérifiée ; sinon une image générée
  const free = env.FREE_PHOTOS === "1" ? await findFreePhoto(env, r.name, r.image_prompt).catch(() => null) : null;
  const img = free ?? (await generateImage(env, r.image_prompt || r.name));
  const ext = img.type.includes("png") ? "png" : img.type.includes("webp") ? "webp" : "jpg";
  const key = `recipes/${p.recipeId}-${Date.now().toString(36)}.${ext}`;
  await putImage(env, key, img.bytes, img.type);
  const old = await env.DB.prepare("SELECT image_key FROM recipes WHERE id = ?").bind(p.recipeId).first<{ image_key: string | null }>();
  await env.DB.prepare("UPDATE recipes SET image_key = ?, image_credit = ? WHERE id = ?").bind(key, free ? JSON.stringify(free.credit) : null, p.recipeId).run();
  if (old?.image_key) await deleteImage(env, old.image_key);
}

const REFRESH_BATCH = 20;

async function refreshPrices(env: Env, p: { offset: number }) {
  const rows = await env.DB.prepare("SELECT DISTINCT product_id FROM store_products ORDER BY product_id LIMIT ? OFFSET ?")
    .bind(REFRESH_BATCH, p.offset)
    .all<{ product_id: string }>();
  for (const { product_id } of rows.results) {
    try {
      const detail = await getProduct(product_id);
      for (const sp of detail.prices ?? []) {
        // En rabais : vrai prix régulier et vrai rabais d'après l'historique ; sinon le prix actuel est le prix régulier.
        let h: PriceInsight = { regularPrice: sp.price, lowPrice: null, discounted: false, deal: null };
        let checked: number | null = now();
        if (sp.discounted) {
          try { h = analyzeHistory(await getHistory(product_id, sp.store), sp); }
          catch { h = { regularPrice: null, lowPrice: null, discounted: true, deal: null }; checked = null; }
        }
        await env.DB.prepare(
          `UPDATE store_products SET price = ?, discounted = ?, regular_price = ?, low_price = COALESCE(?, low_price), deal = ?,
             history_at = COALESCE(?, history_at), updated_at = ?
           WHERE product_id = ? AND store = ?`,
        )
          .bind(sp.price, h.discounted ? 1 : 0, Math.max(sp.price, h.regularPrice ?? sp.price), h.lowPrice, h.deal, checked, now(), product_id, sp.store)
          .run();
      }
    } catch {
      /* produit retiré : on garde le dernier prix connu */
    }
  }
  if (rows.results.length === REFRESH_BATCH) await enqueue(env, "refresh_prices", { offset: p.offset + REFRESH_BATCH });
}

// ---------- Exécution ----------

// Sous-requêtes maximales estimées par tâche (forfait gratuit : 50 par exécution).
const COST: Record<string, number> = { gen_recipes: 5, import_recipes: 5, tag_diets: 3, tag_macros: 3, resolve_ingredient: 8, retry_terms: 3, gen_image: 3, refresh_prices: REFRESH_BATCH + 1 };
const HANDLERS: Record<string, (env: Env, p: any) => Promise<void>> = {
  gen_recipes: genRecipes,
  import_recipes: importRecipes,
  tag_diets: tagDiets,
  tag_macros: tagMacros,
  resolve_ingredient: resolveIngredient,
  retry_terms: retryTerms,
  gen_image: genImage,
  refresh_prices: refreshPrices,
};

/** Traite les tâches en file. `maxJobs` limite la durée quand quelqu'un attend la réponse (/admin/run). */
export async function runJobs(env: Env, budget = 40, maxJobs = Infinity, onlyKind?: string, parallel = 1) {
  const deadline = Date.now() + 8 * 60_000;
  const done: string[] = [];
  // Les ingrédients d'abord : une recette n'est utilisable que lorsque ses ingrédients ont un prix.
  const jobs = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'queued' AND run_after <= ? AND (?2 IS NULL OR kind = ?2)
     ORDER BY CASE kind WHEN 'refresh_prices' THEN 0 WHEN 'resolve_ingredient' THEN 1 WHEN 'retry_terms' THEN 1 WHEN 'import_recipes' THEN 2 WHEN 'tag_diets' THEN 2 WHEN 'tag_macros' THEN 2 WHEN 'gen_recipes' THEN 3 ELSE 4 END,
       -- Recettes : d'abord les combinaisons cuisine + repas qui en ont le moins (banque équilibrée)
       CASE kind WHEN 'gen_recipes' THEN (SELECT COUNT(*) FROM recipes r WHERE r.cuisine = json_extract(jobs.payload, '$.cuisine') AND r.meal = json_extract(jobs.payload, '$.meal')) ELSE 0 END,
       id LIMIT 100`,
  )
    .bind(now(), onlyKind ?? null)
    .all<{ id: number; kind: string; payload: string; attempts: number }>();

  const limited = new Set<string>(); // genres de tâches qui viennent d'atteindre une limite : inutile d'insister
  const queue = [...jobs.results];
  let stop = false;
  // Plusieurs tâches à la fois (« parallel ») : l'IA met du temps à répondre, pas à accepter les demandes.
  const worker = async () => {
  while (!stop && queue.length) {
    const job = queue.shift()!;
    if (limited.has(job.kind)) continue;
    const cost = COST[job.kind] ?? 10;
    if (cost > budget) continue;
    budget -= cost;
    try {
      await HANDLERS[job.kind](env, JSON.parse(job.payload));
      await env.DB.prepare("UPDATE jobs SET status = 'done' WHERE id = ?").bind(job.id).run();
      done.push(`${job.kind}#${job.id}`);
    } catch (e) {
      const attempts = job.attempts + 1;
      // Quota épuisé ou panne : on réessaie dans 6 h. Le site continue de fonctionner avec la banque existante.
      // Limite par minute (429) : nouvel essai bientôt. Quota du jour épuisé : dans 6 h. Autre erreur : 30 min.
      const msg = String((e as Error).message);
      if (/ 429 /.test(msg)) limited.add(job.kind);
      const delay = !(e instanceof AllProvidersFailed) ? 30 * 60_000 : / 429/.test(msg) && !/daily|4006/.test(msg) ? 15 * 60_000 : 6 * 3600_000;
      await env.DB.prepare("UPDATE jobs SET attempts = ?, last_error = ?, run_after = ?, status = ? WHERE id = ?")
        .bind(attempts, String((e as Error).message).slice(0, 500), now() + delay, attempts >= 5 ? "failed" : "queued", job.id)
        .run();
    }
    if (budget < 3 || done.length >= maxJobs || Date.now() > deadline) stop = true;
  }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  return done;
}

/** Remplit la banque de départ : `rounds` × `count` recettes pour chaque cuisine et chaque repas. */
export async function seed(env: Env, rounds = 2, count = 8) {
  let n = 0;
  for (let i = 0; i < rounds; i++)
    for (const c of CUISINES) for (const m of MEALS) { await enqueue(env, "gen_recipes", { cuisine: c.id, meal: m.id, count }); n++; }
  return n;
}

export async function cleanup(env: Env) {
  const today = new Date().toISOString().slice(0, 10);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM rate_limits WHERE day < ?").bind(today),
    env.DB.prepare("DELETE FROM jobs WHERE status = 'done' AND created_at < ?").bind(now() - 7 * 86400_000),
  ]);
}
