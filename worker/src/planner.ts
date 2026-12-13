// Planificateur de menus — code pur, sans IA ni réseau.
// Garantit que le total ne dépasse jamais la cible (budget × BUDGET_SAFETY).

import { ingredientKey, isFree, normalize } from "./epiceries";
import { macroDistance, macroPlan, portionFor } from "./macros";
import { COMPLEMENTS, dayTotals, solveDay, type Complement } from "./macroSolve";
import { breakfastKind, breakfastFamily, matchesCategory } from "./breakfast";
import { hasMeat } from "./meat";
import { MEAL_SHARE as MEAL_SHARE_OF } from "../../shared/options";
import {
  BREAKFAST_CATEGORIES, BREAKFAST_CHOICES, BUDGET_SAFETY,
  DIETS, STYLES,
  type DietId,
  type HomemadeRecipe,
  type ListItem,
  type MealId,
  type Nutrition,
  type AlternativesResponse,
  type PlanEdit,
  type PlanRequest,
  type PlanResponse,
  type RecipeIngredient,
  type RecipeView,
  type StyleId,
  type Unit,
  type WeekPlan,
} from "../../shared/options";

export interface PlannerRecipe {
  id: string;
  name: string;
  cuisine: string;
  meal: MealId;
  styles: StyleId[];
  diets: DietId[];
  servings: number;
  ingredients: RecipeIngredient[];
  steps: string[];
  kcal: number;
  protein: number;
  carbs: number; // glucides par portion (g)
  fat: number; // lipides par portion (g)
  meat?: boolean; // contient viande, volaille, poisson ou fruits de mer (calculé au chargement)
  image: string | null;
  imageCredit?: RecipeView["imageCredit"]; // photo libre de droits ; absent = image générée
}

export interface IngredientInfo {
  name: string;
  section: string; // rayon
  pantry: boolean;
  unitWeightG: number | null; // poids moyen d'une unité (ex. 1 oignon ≈ 150 g)
  homemade: (HomemadeRecipe & { displayName?: string }) | null;
  specialty: { where: string; priceMax: number; sizeQty: number; sizeUnit: Unit } | null;
}

export interface StoreProduct {
  ingredient: string;
  store: string; // bannière où l'acheter
  productName: string;
  sizeQty: number;
  sizeUnit: Unit;
  price: number; // prix actuel (rabais inclus)
  regularPrice: number; // prix sans rabais (≥ price)
  discounted: boolean;
  deal?: "vrai" | "plancher" | null; // vrai rabais, ou plus bas prix de l'année (historique)
  estimated?: boolean; // produit non suivi dans cette bannière : prix le plus élevé relevé ailleurs
}

export interface PlannerData {
  recipes: PlannerRecipe[];
  ingredients: Map<string, IngredientInfo>;
  products: Map<string, StoreProduct[]>; // clé = ingrédient : formats offerts dans l'épicerie choisie (même unité)
}

type Source = "store" | "specialty";

interface Need {
  ingredient: string;
  qty: number; // dans l'unité de l'emballage
  source: Source;
  pantry: boolean;
}

interface Resolved {
  recipe: PlannerRecipe;
  needs: Need[];
  homemade: string[];
  specialty: string[];
  portion?: number; // diète par macros : portion ajustée par personne (1 = portion de la recette)
}

export function convert(qty: number, from: Unit, to: Unit, unitWeightG: number | null): number | null {
  if (from === to) return qty;
  const massLike = (u: Unit) => u === "g" || u === "ml"; // densité ≈ 1
  if (massLike(from) && massLike(to)) return qty;
  if (!unitWeightG || unitWeightG <= 0) return null;
  if (from === "unite") return qty * unitWeightG;
  return qty / unitWeightG;
}

/** Vérifie qu'une recette est réalisable à l'épicerie choisie et calcule ses besoins pour `people` personnes. */
export function resolveRecipe(
  recipe: PlannerRecipe,
  people: number,
  data: PlannerData,
  onlyStore: boolean,
): Resolved | null {
  const scale = people / recipe.servings;
  const needs: Need[] = [];
  const homemade: string[] = [];
  const specialty: string[] = [];

  const addFromStore = (name: string, qty: number, unit: Unit): boolean => {
    const product = data.products.get(name)?.[0];
    const info = data.ingredients.get(name);
    if (!product) return false;
    const q = convert(qty, unit, product.sizeUnit, info?.unitWeightG ?? null);
    if (q === null) return false;
    needs.push({ ingredient: name, qty: q, source: "store", pantry: !!info?.pantry });
    return true;
  };

  for (const ing of recipe.ingredients) {
    if (isFree(ing.name)) continue; // eau du robinet : rien à acheter
    const need = ing.qty * scale;
    if (addFromStore(ing.name, need, ing.unit)) continue;

    const info = data.ingredients.get(ing.name);
    if (info?.homemade) {
      const h = info.homemade;
      const inYield = convert(need, ing.unit, h.yieldUnit, info.unitWeightG);
      if (inYield === null || h.yieldQty <= 0) return null;
      const factor = inYield / h.yieldQty;
      const ok = h.ingredients.every((sub) => addFromStore(sub.name, sub.qty * factor, sub.unit));
      if (!ok) return null;
      homemade.push(ing.name);
      continue;
    }

    if (info?.specialty && !onlyStore) {
      const s = info.specialty;
      const q = convert(need, ing.unit, s.sizeUnit, info.unitWeightG);
      if (q === null) return null;
      needs.push({ ingredient: ing.name, qty: q, source: "specialty", pantry: false });
      specialty.push(ing.name);
      continue;
    }

    return null; // introuvable et impossible à remplacer
  }

  return { recipe, needs, homemade, specialty };
}

/**
 * Prix et format retenus pour un besoin. Sans quantité (classement des recettes) : le format le moins cher à l'unité.
 * Avec la quantité de la semaine : le format qui coûte le moins une fois arrondi au nombre d'emballages.
 */
function unitCost(data: PlannerData, need: Need, week: number, qty?: number): { price: number; size: number; product?: StoreProduct } {
  if (need.source === "specialty") {
    const s = data.ingredients.get(need.ingredient)!.specialty!;
    return { price: s.priceMax, size: s.sizeQty }; // toujours le haut de la fourchette
  }
  // Semaine 1 : prix réels de la circulaire. Semaines suivantes : prix régulier (prudent).
  const priceOf = (p: StoreProduct) => (week === 1 ? p.price : Math.max(p.price, p.regularPrice));
  const cost = (p: StoreProduct) =>
    qty === undefined ? priceOf(p) / p.sizeQty : Math.max(1, Math.ceil(qty / p.sizeQty - 1e-9)) * priceOf(p);
  let best: StoreProduct | null = null;
  for (const p of data.products.get(need.ingredient)!) if (!best || cost(p) < cost(best)) best = p;
  return { price: priceOf(best!), size: best!.sizeQty, product: best! };
}

/** Coût fractionnel (sans arrondi aux emballages) — sert seulement à classer les recettes. */
function approxCost(r: Resolved, data: PlannerData, week: number): number {
  let c = 0;
  for (const n of r.needs) {
    const { price, size } = unitCost(data, n, week);
    c += (n.qty / size) * price;
  }
  return c;
}

/** Part du coût d'une recette (hors garde-manger) qui vient de produits en rabais cette semaine. */
function specialShare(r: Resolved, data: PlannerData): number {
  let all = 0, onSale = 0;
  for (const n of r.needs) {
    if (n.pantry || n.source !== "store") continue;
    const { price, size, product } = unitCost(data, n, 1);
    const c = (n.qty / size) * price;
    all += c;
    if (product?.discounted) onSale += c;
  }
  return all > 0 ? onSale / all : 0;
}
const SPECIALS_MIN_SHARE = 0.35;

interface Slot {
  week: number;
  day: number;
  meal: MealId;
  r: Resolved;
  lockedId?: string;
  candidates?: Resolved[];
}

const round2 = (x: number) => Math.round(x * 100) / 100;

function sizeLabel(qty: number, unit: Unit): string {
  if (unit === "unite") return `${qty} unité${qty > 1 ? "s" : ""}`;
  if (unit === "g") return qty >= 1000 ? `${qty / 1000} kg` : `${qty} g`;
  return qty >= 1000 ? `${qty / 1000} L` : `${qty} ml`;
}

/** Coût réel d'un plan, au nombre d'emballages achetés. Les items de garde-manger sont achetés une fois, en semaine 1. */
export function costPlan(slots: Slot[], data: PlannerData, weeks: number, pantryOwned = false) {
  const perWeek: { list: ListItem[]; pantry: ListItem[]; specialty: ListItem[]; total: number }[] = [];
  const pantryNeeds = new Map<string, number>();
  const pantryFirst = new Map<string, string>(); // forme commune → premier nom rencontré (son produit est utilisé)
  for (const s of slots) for (const n of s.r.needs) {
    if (!n.pantry) continue;
    const k = ingredientKey(n.ingredient);
    if (!pantryFirst.has(k)) pantryFirst.set(k, n.ingredient);
    const name = pantryFirst.get(k)!;
    pantryNeeds.set(name, (pantryNeeds.get(name) ?? 0) + n.qty);
  }

  let grand = 0;
  for (let w = 1; w <= weeks; w++) {
    const agg = new Map<string, Need>();
    for (const s of slots) {
      if (s.week !== w) continue;
      for (const n of s.r.needs) {
        if (n.pantry) continue;
        // « œufs » et « oeuf » : un seul article (même unité requise pour additionner)
        const key = `${n.source}:${ingredientKey(n.ingredient)}`;
        const prev = agg.get(key);
        const sameUnit = !prev || data.products.get(prev.ingredient)?.[0]?.sizeUnit === data.products.get(n.ingredient)?.[0]?.sizeUnit;
        if (prev && !sameUnit) agg.set(`${key}:${n.ingredient}`, { ...n });
        else agg.set(key, prev ? { ...prev, qty: prev.qty + n.qty } : { ...n });
      }
    }
    if (w === 1) for (const [ingredient, qty] of pantryNeeds) agg.set(`pantry:${ingredient}`, { ingredient, qty, source: "store", pantry: true });

    const list: ListItem[] = [];
    const pantry: ListItem[] = [];
    const specialty: ListItem[] = [];
    let total = 0;
    for (const n of agg.values()) {
      const { price, size, product } = unitCost(data, n, w, n.qty);
      const packages = Math.max(1, Math.ceil(n.qty / size - 1e-9));
      const line = round2(packages * price);
      if (!(n.pantry && pantryOwned)) total += line; // garde-manger supposé déjà à la maison : listé, pas compté
      const info = data.ingredients.get(n.ingredient);
      const item: ListItem = {
        ingredient: n.ingredient,
        product: n.source === "specialty" ? `${n.ingredient} (${info?.specialty?.where ?? "épicerie spécialisée"})` : product!.productName,
        size: n.source === "specialty" ? sizeLabel(info!.specialty!.sizeQty, info!.specialty!.sizeUnit) : sizeLabel(product!.sizeQty, product!.sizeUnit),
        packages,
        unitPrice: price,
        total: line,
        discounted: n.source === "store" && w === 1 && !!product?.discounted,
        // Rabais réel : prix régulier de l'emballage et type de rabais, pour afficher l'économie
        ...(n.source === "store" && w === 1 && product?.discounted && product.regularPrice > product.price + 0.004
          ? { regularPrice: product.regularPrice, ...(product.deal ? { deal: product.deal } : {}) } : {}),
        estimated: n.source === "store" && !!product?.estimated,
        ...(n.source === "store" && product ? { store: product.store as ListItem["store"] } : {}),
        section: info?.section ?? "Autres",
      };
      (n.source === "specialty" ? specialty : n.pantry ? pantry : list).push(item);
    }
    const bySection = (a: ListItem, b: ListItem) => a.section.localeCompare(b.section, "fr") || a.product.localeCompare(b.product, "fr");
    list.sort(bySection);
    pantry.sort(bySection);
    perWeek.push({ list, pantry, specialty, total: round2(total) });
    grand += total;
  }
  return { perWeek, total: round2(grand) };
}

export function validateRequest(req: PlanRequest): string | null {
  if (!req || typeof req !== "object") return "Requête invalide.";
  if (!req.store && !req.stores?.length) return "Choisissez au moins une épicerie.";
  if (!req.meals?.length) return "Choisissez au moins un repas.";
  if (!(req.weeks >= 1 && req.weeks <= 4)) return "La durée doit être de 1 à 4 semaines.";
  if (!(req.people >= 1 && req.people <= 20)) return "Le nombre de personnes doit être de 1 à 20.";
  if (!req.cuisines?.length) return "Choisissez au moins une cuisine.";
  if (!(req.budget > 0)) return "Entrez un budget.";
  return null;
}

const CUISINE_ADJ: Record<string, string> = {
  quebecoise: "québécoises", haitienne: "haïtiennes", chinoise: "chinoises", vietnamienne: "vietnamiennes", grecque: "grecques",
  libanaise: "libanaises", italienne: "italiennes", mexicaine: "d’Amérique centrale", indienne: "indiennes", marocaine: "marocaines",
  thailandaise: "thaïlandaises", portugaise: "portugaises", venezuelienne: "vénézuéliennes", colombienne: "colombiennes",
  peruvienne: "péruviennes", dominicaine: "dominicaines",
};
const CUISINE_NOUN: Record<string, string> = {
  quebecoise: "cuisine québécoise", haitienne: "cuisine haïtienne", chinoise: "cuisine chinoise", vietnamienne: "cuisine vietnamienne",
  grecque: "cuisine grecque", libanaise: "cuisine libanaise", italienne: "cuisine italienne", mexicaine: "cuisine d’Amérique centrale",
  indienne: "cuisine indienne", marocaine: "cuisine marocaine", thailandaise: "cuisine thaïlandaise", portugaise: "cuisine portugaise",
  venezuelienne: "cuisine vénézuélienne", colombienne: "cuisine colombienne", peruvienne: "cuisine péruvienne", dominicaine: "cuisine dominicaine",
};
// Familles de cuisines : l'appoint vient d'abord des cuisines voisines de celles choisies.
const FAMILIES: string[][] = [
  ["haitienne", "dominicaine", "venezuelienne", "colombienne", "peruvienne", "mexicaine"],
  ["chinoise", "vietnamienne", "thailandaise", "indienne"],
  ["grecque", "libanaise", "italienne", "marocaine", "portugaise"],
  ["quebecoise", "portugaise", "italienne"],
];
const closeness = (chosen: readonly string[], c: string) =>
  chosen.includes(c) ? 0 : FAMILIES.some((f) => f.includes(c) && chosen.some((x) => f.includes(x))) ? 1 : 2;
const joinFr = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} et ${xs[xs.length - 1]}`);
/** « cuisine vénézuélienne et cuisine colombienne » ou « vénézuéliennes et colombiennes » */
function cuisineList(ids: readonly string[], form: "noun" | "adj" = "noun") {
  return joinFr(ids.map((c) => (form === "adj" ? CUISINE_ADJ[c] : CUISINE_NOUN[c]) ?? c));
}

/**
 * Comme planMenu, mais un budget minimum proposé est vérifié : on refait le calcul avec ce montant et on l'augmente
 * jusqu'à ce qu'il donne vraiment un menu complet. « Essayer avec X $ » fonctionne donc à coup sûr.
 */
export function planMenuChecked(req: PlanRequest, data: PlannerData, imageUrl: (r: PlannerRecipe) => string | null): PlanResponse {
  const res = planMenu(req, data, imageUrl);
  if (res.ok || res.reason !== "budget" || !res.minBudget) return res;
  let m = res.minBudget;
  for (let i = 0; i < 8; i++) {
    const again = planMenu({ ...req, budget: m }, data, imageUrl);
    if (again.ok) return { ...res, minBudget: m, message: res.message.replace(`${res.minBudget} $`, `${m} $`) };
    if (again.reason !== "budget" || !again.minBudget) break;
    m = Math.max(m + 2, again.minBudget);
  }
  return { ...res, minBudget: m, message: res.message.replace(`${res.minBudget} $`, `${m} $`) };
}

/** Prévisualisations complètes et indépendantes. Le client ne conserve que le choix confirmé. */
export function replacementOptions(req: PlanRequest, data: PlannerData, image: (r: PlannerRecipe) => string | null, edit: PlanEdit): AlternativesResponse {
  if (!edit?.day || !edit.week) return { ok: false, reason: "invalid", message: "Sélectionne un repas précis." };
  if (edit.category !== undefined && (edit.meal !== "dejeuner" || !Object.hasOwn(BREAKFAST_CATEGORIES, edit.category)))
    return { ok: false, reason: "invalid", message: "Catégorie de déjeuner inconnue." };
  const limit = edit.meal === "dejeuner" ? BREAKFAST_CHOICES : 4;
  const options: Extract<AlternativesResponse, { ok: true }>["options"] = [];
  const tried = new Set<string>();
  let failure: Extract<PlanResponse, { ok: false }> | undefined;
  // Limiter les résolutions de macros sur le Worker. Un essai rejeté ne masque
  // pas les autres recettes qui pourraient satisfaire les objectifs.
  for (let attempt = 0; attempt < limit + 2 && options.length < limit; attempt++) {
    const count = tried.size;
    const result = planMenu(req, data, image, { ...edit, useReserve: true }, tried);
    if (!result.ok) {
      failure ??= result;
      if (count === tried.size || result.reason !== "not_enough_recipes") break;
      continue;
    }
    const slot = result.weeks[edit.week - 1].days[edit.day - 1].meals.find(m => m.meal === edit.meal)!;
    const usual = round2(req.budget * BUDGET_SAFETY);
    const usesReserve = result.total > usual;
    if (!usesReserve) result.target = usual;
    options.push({ plan: result, recipeId: slot.recipeId, usesReserve });
  }
  if (!options.length) return failure!;
  options.sort((a, b) => Number(a.usesReserve) - Number(b.usesReserve));
  return { ok: true, options };
}

export function planMenu(reqIn: PlanRequest, data: PlannerData, imageUrl: (r: PlannerRecipe) => string | null, edit?: PlanEdit, tried?: Set<string>): PlanResponse {
  // Diète par macros : toujours pour 1 personne, avec déjeuner, dîner et souper (toute la journée est planifiée)
  const req: PlanRequest = reqIn?.macros ? { ...reqIn, people: 1, meals: ["dejeuner", "diner", "souper"] } : reqIn;
  const invalid = validateRequest(req);
  if (invalid) return { ok: false, reason: "invalid", message: invalid };

  const normalTarget = round2(req.budget * BUDGET_SAFETY);
  const target = edit?.day && edit.useReserve === true ? req.budget : normalTarget;
  // Diète par macros : cible du jour, alcool compris (null = menu habituel)
  const mp = macroPlan(req.macros, req.habits);
  const invalidEdit = { ok: false, reason: "invalid", message: "Ce menu ne peut plus être recalculé avec les recettes et prix disponibles. Menu conservé." } as const;
  const unavailable = { ok: false, reason: "not_enough_recipes", message: "Aucune autre recette compatible avec tes choix et cette épicerie. Ton menu est conservé." } as const;
  const previous = new Map<string, PlanEdit["slots"][number]>();
  const bank = new Map(data.recipes.map(r => [r.id, r]));
  if (edit) {
    if (!req.meals.includes(edit.meal) || !Array.isArray(edit.slots) || edit.slots.length !== req.weeks * 7 * req.meals.length ||
        (edit.week !== undefined && (!Number.isInteger(edit.week) || edit.week < 1 || edit.week > req.weeks)) ||
        (edit.day !== undefined && (!edit.week || !Number.isInteger(edit.day) || edit.day < 1 || edit.day > 7)) ||
        typeof edit.pantryOwned !== "boolean" || (req.macros && !mp)) return invalidEdit;
    for (const sl of edit.slots) {
      if (!sl || typeof sl.recipeId !== "string" || !Number.isInteger(sl.week) || !Number.isInteger(sl.day) ||
          (mp && (!Number.isFinite(sl.portion) || sl.portion! < 0.5 || sl.portion! > 2.2))) return invalidEdit;
      previous.set(`${sl.week}/${sl.day}/${sl.meal}`, sl);
    }
  }
  const breakfast = req.breakfast ?? "traditional";
  const kinds = new Map(data.recipes.filter(r => r.meal === "dejeuner").map(r => [r.id, breakfastKind(r)]));
  const styles = req.styles?.length ? req.styles : mp ? STYLES.map((x) => x.id as StyleId) : (["normal"] as StyleId[]);
  // Écart à la cible de macros, compté comme un coût : 4 ¢ par point de % et par personne (0 sans diète par macros)
  const fitCost = (r: Resolved) => (mp ? macroDistance(mp, r.recipe) * 0.04 * req.people : 0);

  // 1. Recettes admissibles et réalisables à cette épicerie
  const notices: string[] = [];
  if (req.specialsOnly && req.weeks > 1) notices.push("Les spéciaux changent chaque jeudi : la semaine 1 profite des rabais actuels, les semaines suivantes sont calculées au prix régulier.");
  const eligible = (meal: MealId, cuisines: readonly string[] | null, strictStyles: boolean) => {
    const pool: Resolved[] = [];
    for (const r of data.recipes) {
      if (r.meal !== meal) continue;
      if (meal === "dejeuner") {
        if (edit?.category && !matchesCategory(r, edit.category)) continue;
        const kind = kinds.get(r.id);
        if (kind === "incompatible" || (breakfast !== "mixed" && breakfast !== kind)) continue;
        if (kind === "international" && !(req.cuisines as string[]).includes(r.cuisine)) continue;
      } else if (cuisines && !cuisines.includes(r.cuisine)) continue;
      if (strictStyles && !r.styles.some((s) => styles.includes(s))) continue;
      if (!(req.diets ?? []).every((d) => r.diets.includes(d))) continue; // restrictions : jamais assouplies
      // Dîner et souper : viande, volaille, poisson ou fruits de mer, sauf menu végétarien. Le déjeuner peut être sans viande.
      if (meal !== "dejeuner" && !(req.diets ?? []).includes("vegetarien") && !(r.meat ?? hasMeat(r.ingredients))) continue;
      const portion = mp ? portionFor(mp, meal, r) : 1;
      const res = resolveRecipe(r, req.people * portion, data, req.onlyStore);
      if (res) pool.push(mp ? { ...res, portion } : res);
    }
    return pool;
  };
  const pools = new Map<MealId, Resolved[]>();
  const usedCuisines = new Set<string>();
  for (const meal of req.meals) {
    // Cuisines choisies d'abord ; sinon (recettes pas encore prêtes) d'autres cuisines, puis d'autres genres de repas.
    if (edit && edit.meal !== meal) continue;
    const selected = meal === "dejeuner" && edit?.day && edit.category;
    const tryOthers = selected && edit?.otherStyles === true && !!tried;
    let pool = eligible(meal, req.cuisines, !tryOthers);
    if (selected && !pool.length) {
      const label = BREAKFAST_CATEGORIES[selected];
      const candidates = data.recipes.filter(r => r.meal === meal && matchesCategory(r, selected));
      const matching = candidates.filter(r => {
        const kind = kinds.get(r.id);
        return kind !== "incompatible" && (breakfast === "mixed" || kind === breakfast)
          && (kind !== "international" || (req.cuisines as string[]).includes(r.cuisine));
      });
      const safe = matching.filter(r => (req.diets ?? []).every(d => r.diets.includes(d)));
      const blocked = (message: string) => ({ ...unavailable, message: `${label} · ${message} Ton menu est conservé.` });
      if (!matching.length) return blocked("Aucune recette disponible pour ce type de déjeuner et les cuisines choisies.");
      if (!safe.length) {
        const diets = DIETS.filter(d => req.diets.includes(d.id)).map(d => d.label).join(", ");
        return blocked(`Aucune recette ne respecte toutes tes restrictions (${diets}).`);
      }
      if (!tryOthers && eligible(meal, req.cuisines, false).length) {
        const labels = STYLES.filter(x => styles.includes(x.id)).map(x => x.label).join(", ");
        return { ...blocked(`Aucune recette disponible pour le genre choisi (${labels}).`), canTryOtherStyles: true };
      }
      return blocked("Impossible de trouver tous les ingrédients avec les épiceries et les prix disponibles.");
    }
    if (edit && !pool.length) return unavailable;
    if (!pool.length) {
      pool = eligible(meal, null, true);
      if (pool.length) notices.push(`Nous préparons encore les recettes de ${cuisineList(req.cuisines)} pour ce repas : ton menu utilise d’autres cuisines en attendant.`);
    }
    if (!pool.length) pool = eligible(meal, null, false);
    if (pool.length === 0) {
      return {
        ok: false,
        reason: "not_enough_recipes",
        message: "Aucune recette ne respecte encore ces restrictions alimentaires pour cette épicerie. Réessaie bientôt : de nouvelles recettes s’ajoutent chaque jour.",
      };
    }
    // Classer les deux familles séparément pour ne pas en éliminer une par accident.
    const rankPool = (pool: Resolved[]) => {
      // Spéciaux : recettes dont une bonne part du coût est en rabais cette semaine ; s'il y en a trop peu, les plus avantageuses
      if (pool.length && req.specialsOnly) {
        const scored = pool.map((r) => ({ r, s: specialShare(r, data) })).sort((a, b) => b.s - a.s);
        const good = scored.filter((x) => x.s >= SPECIALS_MIN_SHARE);
        if (new Set(good.map((x) => normalize(x.r.recipe.name))).size >= 6) pool = good.map((x) => x.r);
        else if (scored.some((x) => x.s > 0)) {
          pool = scored.filter((x) => x.s > 0).slice(0, Math.max(12, good.length)).map((x) => x.r);
          if (!notices.some((n) => n.startsWith("Peu de spéciaux"))) notices.push("Peu de spéciaux correspondent à tes choix cette semaine : ton menu prend les recettes qui en profitent le plus.");
        } else if (!notices.some((n) => n.startsWith("Aucun spécial"))) notices.push("Aucun spécial ne correspond à tes choix cette semaine : ton menu est fait au meilleur prix habituel.");
      }
      if (mp) {
        // Garde les recettes les plus proches de la cible (au moins 12, et au moins 6 plats différents)
        const sorted = [...pool].sort((a, b) => macroDistance(mp, a.recipe) - macroDistance(mp, b.recipe));
        const keep: Resolved[] = [];
        const seen = new Set<string>();
        for (const r of sorted) {
          if (keep.length >= Math.max(10, Math.ceil(sorted.length * 0.15)) && seen.size >= 6) break; // les 15 % les plus proches
          keep.push(r);
          seen.add(normalize(r.recipe.name));
        }
        pool = keep;
      }
      return pool;
    };
    pool = meal === "dejeuner" && breakfast === "mixed"
      ? ["traditional", "international"].flatMap(k => rankPool(pool.filter(r => kinds.get(r.recipe.id) === k)))
      : rankPool(pool);
    for (const r of pool) usedCuisines.add(r.recipe.cuisine);
    // Moins de 4 plats différents : on complète avec d'autres cuisines plutôt que de répéter le même plat
    const names = new Set(pool.map((r) => normalize(r.recipe.name)));
    if (!edit && meal !== "dejeuner" && names.size < 4) {
      const extra = eligible(meal, null, true)
        .filter((r) => !pool.includes(r) && !names.has(normalize(r.recipe.name)))
        .sort((a, b) => closeness(req.cuisines, a.recipe.cuisine) - closeness(req.cuisines, b.recipe.cuisine));
      if (extra.length) {
        pool = [...pool, ...extra.slice(0, Math.max(0, 6 - names.size) * 3)];
        if (!notices.some((n) => n.startsWith("Pour varier"))) notices.push("Pour varier ton menu, nous avons ajouté quelques recettes d’autres cuisines, le temps que ta sélection s’enrichisse.");
      }
    }
    if (!edit?.day && meal === "dejeuner" && breakfast === "mixed" && new Set(pool.map(r => kinds.get(r.recipe.id))).size < 2)
      return { ok: false, reason: "not_enough_recipes", message: "Il manque un des deux types de déjeuners pour ces choix. Essaie une autre cuisine ou un seul type de déjeuner." };
    pools.set(meal, pool);
  }
  const waiting = req.cuisines.filter((c) => !usedCuisines.has(c));
  if (waiting.length && waiting.length < req.cuisines.length)
    notices.push(req.specialsOnly
      ? `Aucune recette ${cuisineList(waiting, "adj").replace(/s(?= |$)/g, "").replace(" et ", " ou ")} ne profite des spéciaux cette semaine : ton menu utilise tes autres cuisines.`
      : `Les recettes ${cuisineList(waiting, "adj")} arrivent bientôt : ton menu utilise tes autres cuisines pour l’instant.`);

  // 2. Sélection initiale : variété d'abord, en alternant les cuisines, du moins cher au plus cher
  const slots: Slot[] = [];
  const useCount = new Map<string, number>(); // par nom de plat
  const dish = (r: Resolved) => normalize(r.recipe.name);
  // Une garniture différente ne change pas la famille du déjeuner.
  const families = new Map((pools.get("dejeuner") ?? []).map(({ recipe }) =>
    [recipe.id, kinds.get(recipe.id) === "traditional" ? breakfastFamily(recipe.name) : undefined]));
  const family = (r: Resolved) => families.get(r.recipe.id) ?? dish(r);
  const periodFamilies = new Map<string, number>();
  let lastFamily = "";
  // Même avec des familles distinctes, éviter la même garniture deux matins de suite.
  const fruits = new Map((pools.get("dejeuner") ?? []).map(({ recipe }) =>
    [recipe.id, recipe.ingredients.map(i => normalize(i.name).match(/^(banane|pomme|poire|fraise|mangue|bleuet|framboise|peche)s?$/)?.[1])
      .filter((f): f is string => !!f)]));
  let lastFruits: string[] = [];
  const repeatedFruit = (r: Resolved) => Number(fruits.get(r.recipe.id)?.some(f => lastFruits.includes(f)) ?? false);
  for (let w = 1; w <= req.weeks; w++) {
    for (const meal of req.meals) {
      const pool = pools.get(meal) ?? [];
      const byCuisine = new Map<string, Resolved[]>();
      for (const r of pool) {
        const list = byCuisine.get(r.recipe.cuisine) ?? [];
        list.push(r);
        byCuisine.set(r.recipe.cuisine, list);
      }
      for (const list of byCuisine.values()) list.sort((a, b) => approxCost(a, data, w) + fitCost(a) - approxCost(b, data, w) - fitCost(b));
      // Les cuisines choisies se relaient ; les recettes d'appoint (autres cuisines) ne servent qu'à compléter
      const all = [...byCuisine.keys()];
      const chosen = all.filter((c) => (req.cuisines as readonly string[]).includes(c));
      const cuisines = chosen.length ? chosen : all;
      const familyCount = new Map<string, number>();
      const frequency = (r: Resolved) => familyCount.get(family(r)) ?? 0;
      let prev: string | null = null;
      const weekCount = new Map<string, number>();
      for (let d = 1; d <= 7; d++) {
        // Les cuisines choisies se relaient d'un jour à l'autre
        const old = previous.get(`${w}/${d}/${meal}`);
        const prior = old && bank.get(old.recipeId.split("@")[0]);
        if (edit && (!old || !prior || prior.meal !== meal)) return invalidEdit;
        if (edit && old && prior && (edit.meal !== meal || (edit.week && edit.week !== w) || (edit.day && edit.day !== d))) {
          if (!req.diets.every(id => prior.diets.includes(id))) return invalidEdit;
          const fixed = resolveRecipe(prior, req.people * (mp ? old.portion! : 1), data, req.onlyStore);
          if (!fixed) return invalidEdit;
          if (mp) fixed.portion = old.portion;
          slots.push({ week: w, day: d, meal, r: fixed, lockedId: old.recipeId });
          prev = dish(fixed);
          weekCount.set(prev, (weekCount.get(prev) ?? 0) + 1);
          continue;
        }
        const mixed = meal === "dejeuner" && breakfast === "mixed";
        const kind = d % 2 ? "traditional" : "international";
        // Pour un remplacement explicite, le type n’est pas lié au numéro
        // du jour, mais la semaine variée doit garder les deux types.
        const otherKinds = mixed && edit?.day && edit.category
          ? new Set(edit.slots.filter(s => s.week === w && s.meal === meal && s.day !== d)
            .map(s => kinds.get(s.recipeId.split("@")[0])))
          : null;
        const oldDish = prior && normalize(prior.name);
        const allowed = (r: Resolved) => !tried?.has(dish(r)) && (!prior || (r.recipe.id !== prior.id && dish(r) !== oldDish)) &&
          (!mixed || (otherKinds ? otherKinds.has(kinds.get(r.recipe.id) === "traditional" ? "international" : "traditional")
            : kinds.get(r.recipe.id) === kind));
        const choices = prior || mixed ? pool.filter(allowed) : pool;
        if (!choices.length) return unavailable;
        if (edit?.day) {
          // Tenir compte de la semaine entière, même pour un remplacement du lundi.
          // Une recette écartée reste un dernier recours si elle seule respecte le budget.
          const recent = new Map<string, number>();
          if (Array.isArray(edit.recent)) {
            for (const id of edit.recent.slice(-50)) {
              const recipe = typeof id === "string" && bank.get(id.split("@")[0]);
              if (recipe && recipe.meal === meal) recent.set(normalize(recipe.name), recent.size + 1);
            }
          }
          const counts = new Map<string, number>();
          const adjacent = new Set<string>();
          for (const other of previous.values()) {
            if (other.week !== w || other.meal !== meal || other.day === d) continue;
            const recipe = bank.get(other.recipeId.split("@")[0]);
            if (!recipe) continue;
            const name = normalize(recipe.name);
            counts.set(name, (counts.get(name) ?? 0) + 1);
            if (Math.abs(other.day - d) === 1) adjacent.add(name);
          }
          const ranked = choices.map(r => ({
            r, recent: recent.get(dish(r)) ?? 0, adjacent: Number(adjacent.has(dish(r))),
            count: counts.get(dish(r)) ?? 0, cost: approxCost(r, data, w) + fitCost(r),
          })).sort((a, b) => a.recent - b.recent || a.adjacent - b.adjacent || a.count - b.count || a.cost - b.cost);
          const candidates = ranked.map(c => c.r);
          slots.push({ week: w, day: d, meal, r: candidates[0], candidates });
          continue;
        }
        const preferred = byCuisine.get(cuisines[(d - 1 + w) % cuisines.length])!;
        const list = preferred.filter(allowed);
        if (!list.length) list.push(...choices);
        const inWeek = (r: Resolved) => weekCount.get(dish(r)) ?? 0;
        const fits = (r: Resolved) => dish(r) !== prev && inWeek(r) < 2;
        const leastUsed = (xs: Resolved[]) => [...xs].sort((a, b) => (useCount.get(dish(a)) ?? 0) - (useCount.get(dish(b)) ?? 0));
        const traditional = meal === "dejeuner" && (mixed ? kind : breakfast) === "traditional";
        const meatless = traditional ? choices.filter(r => !(r.recipe.meat ?? hasMeat(r.recipe.ingredients))) : [];
        const pick =
          leastUsed(meatless).sort((a, b) => frequency(a) - frequency(b)
            || Number(family(a) === lastFamily) - Number(family(b) === lastFamily)
            || (periodFamilies.get(family(a)) ?? 0) - (periodFamilies.get(family(b)) ?? 0)
            || repeatedFruit(a) - repeatedFruit(b)).find(fits)
          ?? leastUsed(list).find(fits) ?? leastUsed(choices).find(fits) ?? leastUsed(choices).find((r) => dish(r) !== prev) ?? list[0];
        if (traditional) {
          lastFamily = family(pick);
          lastFruits = fruits.get(pick.recipe.id) ?? [];
          familyCount.set(lastFamily, frequency(pick) + 1);
          periodFamilies.set(lastFamily, (periodFamilies.get(lastFamily) ?? 0) + 1);
        }
        useCount.set(dish(pick), (useCount.get(dish(pick)) ?? 0) + 1);
        weekCount.set(dish(pick), inWeek(pick) + 1);
        prev = dish(pick);
        slots.push({ week: w, day: d, meal, r: pick, candidates: choices });
      }
    }
  }

  // 3. Tant que le total dépasse la cible, remplacer les repas les plus chers par des options moins chères.
  //    Préférences : même cuisine (garde la répartition), plats pas encore servis, peu servis, puis le prix.
  //    strict = au plus 2 fois le même plat par semaine.
  //    Rapidité (forfait gratuit : peu de temps de calcul) : les remplacements se décident avec le coût estimé
  //    de chaque plat (en cache) ; la facture exacte, au nombre d'emballages, n'est recalculée qu'une fois par tour.
  const acCache = new Map<string, number>();
  const ac = (r: Resolved, w: number) => {
    const k = `${r.recipe.id}|${w === 1 ? 1 : 2}`;
    let v = acCache.get(k);
    if (v === undefined) { v = approxCost(r, data, w); acCache.set(k, v); }
    return v;
  };
  // Diète par macros : shake et noix. Achetés une fois pour toute la période (semaine 1), comptés dans le budget.
  const extraItems: ListItem[] = [];
  let extrasCost = 0;
  for (const e of mp?.extras ?? []) {
    const prods = (e.ingredient ? data.products.get(e.ingredient) : undefined)?.filter((p) => p.sizeUnit !== "unite");
    if (!prods?.length) continue; // prix non suivi : listé dans le bilan nutritionnel seulement
    const need = e.perDay * 7 * req.weeks; // g ou ml (densité ≈ 1)
    const cost = (p: StoreProduct) => Math.max(1, Math.ceil(need / p.sizeQty - 1e-9)) * p.price;
    const best = prods.reduce((a, b) => (cost(b) < cost(a) ? b : a));
    const packages = Math.max(1, Math.ceil(need / best.sizeQty - 1e-9));
    const line = round2(packages * best.price);
    extrasCost += line;
    extraItems.push({
      ingredient: e.ingredient!, product: best.productName, size: sizeLabel(best.sizeQty, best.sizeUnit), packages, unitPrice: best.price, total: line,
      discounted: best.discounted, ...(best.discounted && best.regularPrice > best.price + 0.004 ? { regularPrice: best.regularPrice } : {}),
      store: best.store as ListItem["store"], section: "Tes extras (noix)",
    });
  }
  // Alcool acheté à l'épicerie (bière, vin, mélange des cocktails) : prix estimé, chaque semaine, compté dans le budget
  const alcoholItems: ListItem[] = [];
  let alcoholWeek = 0;
  for (const a of mp?.alcohol ?? []) {
    if (!(a.costPerWeek > 0)) continue;
    alcoholWeek += a.costPerWeek;
    alcoholItems.push({
      ingredient: a.label, product: a.mixer ? `${a.mixer[0].toUpperCase()}${a.mixer.slice(1)} pour ${a.label.toLowerCase()} (l’alcool à la SAQ)` : a.label,
      size: a.mixer ? `${a.perWeek} cocktail${a.perWeek > 1 ? "s" : ""}` : a.buy, packages: 1, unitPrice: a.costPerWeek, total: a.costPerWeek,
      discounted: false, estimated: true, section: "Alcool et boissons (prix estimé)",
    });
  }
  alcoholWeek = round2(alcoholWeek);
  const alcoholCost = round2(alcoholWeek * req.weeks);
  extrasCost = round2(extrasCost);
  let goalT = round2(target - extrasCost - alcoholCost); // ce qui reste du budget pour les repas
  if (goalT <= 0)
    return { ok: false, reason: "budget", message: `Tes extras et ton alcool coûtent déjà ${(extrasCost + alcoholCost).toFixed(2).replace(".", ",")} $ pour la période : augmente ton budget pour avoir aussi des repas.`, minBudget: Math.ceil((extrasCost + alcoholCost + 20) / BUDGET_SAFETY) };

  let pantryOwned = edit?.pantryOwned ?? false;
  let total = costPlan(slots, data, req.weeks, pantryOwned).total;
  // Le coût marginal dépend des emballages partagés. Essayer aussi les plats
  // plus chers à la portion si le premier choix dépasse le budget.
  if (edit?.day && total > goalT) {
    const slot = slots.find(s => !s.lockedId)!;
    let lowest = total;
    for (const candidate of slot.candidates!.slice(1)) {
      slot.r = candidate;
      total = costPlan(slots, data, req.weeks, pantryOwned).total;
      lowest = Math.min(lowest, total);
      if (total <= goalT) break;
    }
    if (total > goalT) {
      const bestTotal = round2(lowest + extrasCost + alcoholCost);
      const canUseReserve = bestTotal <= req.budget && target < req.budget;
      const dollars = (n: number) => n.toFixed(2).replace(".", ",") + " $";
      return { ok: false, reason: "budget", canUseReserve, message: canUseReserve
        ? `La marge de sécurité de 5 % limite le panier à ${dollars(normalTarget)}. Un remplacement est possible dans ton budget de ${dollars(req.budget)} en utilisant cette marge.`
        : `Le panier le moins cher trouvé pour ce remplacement coûte ${dollars(bestTotal)}, soit ${dollars(bestTotal - req.budget)} de plus que ton budget. Ton menu est conservé.` };
    }
  }
  if (tried) tried.add(dish(slots.find(s => !s.lockedId)!.r));
  // maxPerWeek = nombre maximal de fois le même plat dans une semaine
  const reduce = (maxPerWeek: number, familyLimit = maxPerWeek) => {
    for (let round = 0; round < 12 && total > goalT; round++) {
      const weekCount = new Map<string, number>();
      const periodCount = new Map<string, number>();
      for (const o of slots) {
        weekCount.set(`${o.week}|${dish(o.r)}`, (weekCount.get(`${o.week}|${dish(o.r)}`) ?? 0) + 1);
        periodCount.set(dish(o.r), (periodCount.get(dish(o.r)) ?? 0) + 1);
      }
      const est0 = slots.reduce((sum, o) => sum + ac(o.r, o.week), 0);
      const goal = est0 * (goalT / total) - 0.5; // ce que l'estimation doit atteindre pour passer sous la cible
      let est = est0;
      let changed = false;
      const order = slots.map((_, i) => i).sort((x, y) => ac(slots[y].r, slots[y].week) - ac(slots[x].r, slots[x].week));
      for (const i of order) {
        if (est <= goal) break;
        const s = slots[i];
        if (s.lockedId) continue;
        const c = ac(s.r, s.week);
        const inWeek = (r: Resolved) => (weekCount.get(`${s.week}|${dish(r)}`) ?? 0) - (dish(r) === dish(s.r) ? 1 : 0);
        const inPeriod = (r: Resolved) => (periodCount.get(dish(r)) ?? 0) - (dish(r) === dish(s.r) ? 1 : 0);
        const distinct = new Set(pools.get(s.meal)!.map(dish)).size;
        const cap = Math.max(maxPerWeek, Math.ceil(7 / Math.max(1, distinct)));
        // Cuisines choisies d'abord, puis même cuisine que le plat remplacé, puis plats peu servis
        const chosenFirst = (r: Resolved) => ((req.cuisines as readonly string[]).includes(r.recipe.cuisine) ? 0 : 4);
        const rank = (r: Resolved) => chosenFirst(r) + (r.recipe.cuisine === s.r.recipe.cuisine ? 0 : 1) + (inPeriod(r) === 0 ? 0 : inWeek(r) < 2 ? 1 : 2);
        const mornings = new Map<string, number>();
        if (families.get(s.r.recipe.id)) {
          for (const o of slots) if (o !== s && o.meal === "dejeuner" && o.week === s.week)
            mornings.set(family(o.r), (mornings.get(family(o.r)) ?? 0) + 1);
        }
        let best: Resolved | null = null;
        let bestKey = Infinity;
        for (const r of s.candidates!) {
          const rc = ac(r, s.week);
          if (rc >= c - 0.01 || inWeek(r) >= cap) continue;
          const repeats = mornings.size ? mornings.get(family(r)) ?? 0 : 0;
          if (repeats >= familyLimit && family(r) !== family(s.r)) continue;
          const key = repeats * 1e7 + rank(r) * 1e6 + rc + fitCost(r); // diète par macros : l'écart à la cible compte comme un coût
          if (key < bestKey) { bestKey = key; best = r; }
        }
        if (!best) continue;
        // Mise à jour des compteurs
        const oldW = `${s.week}|${dish(s.r)}`, newW = `${s.week}|${dish(best)}`;
        weekCount.set(oldW, (weekCount.get(oldW) ?? 1) - 1);
        weekCount.set(newW, (weekCount.get(newW) ?? 0) + 1);
        periodCount.set(dish(s.r), (periodCount.get(dish(s.r)) ?? 1) - 1);
        periodCount.set(dish(best), (periodCount.get(dish(best)) ?? 0) + 1);
        est += ac(best, s.week) - c;
        s.r = best;
        changed = true;
      }
      if (!changed) break;
      total = costPlan(slots, data, req.weeks, pantryOwned).total;
    }
  };
  // Ordre des ajustements : la variété passe avant tout le reste.
  if (pantryOwned) notices.push("Ton garde-manger est déjà à la maison. Ces articles sont exclus du total.");
  // Économiser d’abord en gardant des familles différentes chaque matin.
  reduce(2, 1);
  if (total > goalT) reduce(2);
  if (total > goalT && !edit) {
    // 1. Le garde-manger (sel, huile, épices…) est supposé déjà à la maison : la variété est préservée
    pantryOwned = true;
    total = costPlan(slots, data, req.weeks, true).total;
    reduce(2);
    notices.push("Ton budget suppose que tu as déjà le garde-manger (sel, huile, épices…) : ces articles sont listés à part, sans être comptés.");
  }
  if (total > goalT) {
    // 2. Un même plat peut revenir 3, puis au plus 4 fois dans la semaine (jamais plus)
    reduce(3);
    if (total > goalT) reduce(4);
    if (total > goalT) reduce(5);
    if (total > goalT) reduce(7);
    notices.push("Pour respecter ton budget, certains plats reviennent plus souvent dans la semaine.");
  }
  if (total > goalT) {
    if (edit) return { ok: false, reason: "budget", message: "Aucune combinaison trouvée dans ton budget en conservant les autres repas. Menu conservé." };
    // Chaque repas doit être rempli : jamais de repas libre. Le budget minimum = ce que coûte le menu le moins cher trouvé,
    // extras compris, avec la marge habituelle entre les succursales.
    const minBudget = Math.ceil((total + extrasCost + alcoholCost) / BUDGET_SAFETY);
    const nMeals = req.meals.length * 7 * req.weeks;
    return {
      ok: false,
      reason: "budget",
      message: `Ce budget ne couvre pas tes ${nMeals} repas. Avec ${minBudget} $, chacun de tes repas est prévu${extrasCost + alcoholCost > 0 ? " (extras et alcool compris)" : ""}.`,
      minBudget,
    };
  }

  // Les prix à la portion ignorent les restes des emballages. Essayer de
  // rétablir une famille absente en vérifiant le panier complet à chaque essai.
  if (!edit?.day && total <= goalT) {
    const attempts = new Map<number, number>();
    for (const s of slots) {
      if (s.lockedId || s.meal !== "dejeuner" || kinds.get(s.r.recipe.id) !== "traditional") continue;
      const others = slots.filter(o => o !== s && o.meal === s.meal && o.week === s.week);
      const used = new Set(others.map(o => family(o.r)));
      if (!used.has(family(s.r))) continue;
      const original = s.r;
      const cheapest = new Map<string, Resolved>();
      for (const r of s.candidates!) {
        if (used.has(family(r))) continue;
        const current = cheapest.get(family(r));
        if (!current || ac(r, s.week) + fitCost(r) < ac(current, s.week) + fitCost(current))
          cheapest.set(family(r), r);
      }
      let best = original, bestCost = Infinity;
      for (const r of cheapest.values()) {
        // Limiter le travail du Worker sur les longs menus très serrés.
        const count = attempts.get(s.week) ?? 0;
        if (count >= 12) break;
        attempts.set(s.week, count + 1);
        s.r = r;
        const cost = costPlan(slots, data, req.weeks, pantryOwned).total;
        if (cost <= goalT && cost + fitCost(r) < bestCost) {
          best = r;
          bestCost = cost + fitCost(r);
          total = cost;
        }
      }
      s.r = best;
    }
  }

  // 4. Même coût, meilleur ordre : dans chaque semaine, on répartit les plats pour éviter deux jours de suite identiques
  for (let w = 1; w <= req.weeks; w++) {
    for (const meal of req.meals) {
      if (edit || (meal === "dejeuner" && breakfast === "mixed")) continue;
      const days = slots.filter((x) => x.week === w && x.meal === meal).sort((a, b) => a.day - b.day);
      const counts = new Map<string, Resolved[]>();
      for (const x of days) {
        const key = meal === "dejeuner" ? family(x.r) : dish(x.r);
        counts.set(key, [...(counts.get(key) ?? []), x.r]);
      }
      let prevDish: string | null = null;
      for (const x of days) {
        const options = [...counts.entries()].filter(([, l]) => l.length).sort((a, b) => b[1].length - a[1].length);
        const chosen = options.find(([k]) => k !== prevDish) ?? options[0];
        x.r = chosen[1].pop()!;
        prevDish = chosen[0];
      }
    }
  }

  // Diète par macros : portions ajustées et compléments (poulet, thon, riz…) pour respecter la répartition visée.
  // Le budget passe en premier : si les compléments le dépassent, on les réduit ; sinon on refuse avec le minimum.
  let compSlots: Slot[] = [];
  let fullBudget: number | undefined; // budget pour atteindre les macros à 100 %, si plus élevé que celui choisi
  const dayComplements = new Map<string, { c: Complement; g: number }[]>(); // "semaine|jour" → compléments
  if (mp) {
    // Le complément le moins cher par gramme de protéines, et par gramme de glucides, offert dans les épiceries choisies
    const priceOf = (c: Complement) => {
      const p = data.products.get(c.ingredient)?.find((x) => x.sizeUnit === "g" || x.sizeUnit === "ml");
      if (!p) return null;
      const per = c.kind === "protein" ? c.per100.protein : c.per100.carbs;
      return { p, perGram: p.price / p.sizeQty / per };
    };
    const pick = (kind: Complement["kind"], n: number) => COMPLEMENTS.filter((c) => c.kind === kind &&
      !(req.diets.includes("vegetarien") && ["poulet", "thon"].includes(c.id)) &&
      !(req.diets.includes("sans_lactose") && c.id === "yogourt") &&
      !(req.diets.includes("sans_gluten") && c.id === "avoine")).map((c) => ({ c, q: priceOf(c) }))
      .filter((x) => x.q).sort((a, b) => a.q!.perGram - b.q!.perGram).slice(0, n).map((x) => x.c);
    // Deux sources de protéines (chacune au plus 250 g par jour) : une diète riche en protéines atteint sa cible
    const comps = [...pick("protein", 2), ...pick("carbs", 1)];
    const fixed = { kcal: mp.alcoholKcalDay + mp.extrasDay.kcal, protein: mp.extrasDay.protein, carbs: mp.extrasDay.carbs, fat: mp.extrasDay.fat };
    const goal = { kcal: mp.target.kcal, protein: mp.grams.protein, carbs: mp.grams.carbs, fat: mp.grams.fat };
    const solved = new Map<string, number[]>(); // "semaine|jour" → grammes de chaque complément
    const before = slots.map((sl) => sl.r); // portions d'avant l'ajustement, si le budget ne permet pas plus
    for (let w = 1; w <= req.weeks; w++) {
      for (let d = 1; d <= 7; d++) {
        const day = slots.filter((x) => x.week === w && x.day === d);
        if (!day.length) continue;
        const immutable = day.filter(s => s.lockedId);
        const adjustable = day.filter(s => !s.lockedId);
        const baseline = dayTotals(immutable.map(s => s.r.recipe), immutable.map(s => s.r.portion!), [], [], fixed);
        const meals = adjustable.map((x) => ({ kcal: x.r.recipe.kcal, protein: x.r.recipe.protein, carbs: x.r.recipe.carbs, fat: x.r.recipe.fat }));
        const { x, grams } = solveDay(meals, adjustable.map((y) => y.r.portion ?? 1), comps, baseline, goal);
        // Chaque repas du jour reçoit sa propre portion (les quantités à acheter suivent)
        adjustable.forEach((sl, i) => {
          const old = sl.r.portion ?? 1;
          sl.r = { ...sl.r, portion: x[i], needs: sl.r.needs.map((n) => ({ ...n, qty: (n.qty * x[i]) / old })) };
        });
        solved.set(`${w}|${d}`, grams);
      }
    }
    // Compléments à acheter : une « recette » invisible par semaine, avec la somme des grammes
    const buildComps = (scale: number) => {
      compSlots = [];
      dayComplements.clear();
      for (let w = 1; w <= req.weeks; w++) {
        const needs: Need[] = [];
        comps.forEach((c, j) => {
          let g = 0;
          for (let d = 1; d <= 7; d++) {
            const gd = Math.round(((solved.get(`${w}|${d}`)?.[j] ?? 0) * scale) / 10) * 10;
            if (gd > 0) { g += gd; dayComplements.set(`${w}|${d}`, [...(dayComplements.get(`${w}|${d}`) ?? []), { c, g: gd }]); }
          }
          const unit = data.products.get(c.ingredient)?.[0]?.sizeUnit;
          if (g > 0 && unit && unit !== "unite") needs.push({ ingredient: c.ingredient, qty: g, source: "store", pantry: false });
        });
        if (needs.length) compSlots.push({ week: w, day: 0, meal: "souper", r: { recipe: { ...slots[0].r.recipe, id: `complements-${w}`, name: "Compléments" }, needs, homemade: [], specialty: [] } });
      }
    };
    buildComps(1);
    total = costPlan([...slots, ...compSlots], data, req.weeks, pantryOwned).total;
    if (total > goalT) {
      // Portions plus grandes ou compléments trop chers : on réduit les compléments jusqu'à respecter le budget
      let lo = 0, hi = 1;
      for (let k = 0; k < 8; k++) {
        const mid = (lo + hi) / 2;
        buildComps(mid);
        if (costPlan([...slots, ...compSlots], data, req.weeks, pantryOwned).total <= goalT) lo = mid; else hi = mid;
      }
      const fullCost = total;
      fullBudget = Math.ceil((fullCost + extrasCost + alcoholCost) / BUDGET_SAFETY);
      buildComps(lo);
      total = costPlan([...slots, ...compSlots], data, req.weeks, pantryOwned).total;
      if (total > goalT) {
        // Même sans compléments, les portions agrandies coûtent trop : on revient aux portions de départ
        slots.forEach((sl, k) => { sl.r = before[k]; });
        compSlots = [];
        dayComplements.clear();
        total = costPlan(slots, data, req.weeks, pantryOwned).total;
      }
      // Le budget ne se dépasse jamais : les macros s'approchent de la cible autant que le budget le permet
      notices.push("Pour respecter ton budget, les compléments (poulet, riz…) sont réduits : tes macros s’approchent de ta cible sans l’atteindre tout à fait.");
    }
  }

  const costed = costPlan([...slots, ...compSlots], data, req.weeks, pantryOwned);

  // 4. Réponse
  // Une même recette peut être servie en quantités différentes selon le jour.
  const viewId = (s: Slot) => s.lockedId ?? (s.r.portion ? `${s.r.recipe.id}@${s.r.portion}` : s.r.recipe.id);
  const recipes: Record<string, RecipeView> = {};
  for (const s of slots) {
    const r = s.r.recipe;
    const id = viewId(s);
    if (recipes[id]) continue;
    recipes[id] = {
      id,
      name: r.name,
      cuisine: r.cuisine as RecipeView["cuisine"],
      meal: r.meal,
      styles: r.styles,
      servings: req.people,
      ingredients: r.ingredients.map((i) => ({
        name: i.name,
        display: scaleDisplay(i, (req.people * (s.r.portion ?? 1)) / r.servings),
      })),
      steps: r.steps,
      homemade: s.r.homemade.map((name) => {
        const h = data.ingredients.get(name)!.homemade!;
        return { name, steps: h.steps, ingredients: h.ingredients.map((x) => x.display ?? `${x.name}`) };
      }),
      specialty: s.r.specialty.map((name) => {
        const sp = data.ingredients.get(name)!.specialty!;
        return { name, where: sp.where, priceMax: sp.priceMax };
      }),
      kcal: r.kcal,
      protein: r.protein,
      carbs: r.carbs,
      fat: r.fat,
      ...(s.r.portion ? { portion: s.r.portion } : {}),
      image: imageUrl(r),
      ...(r.image && r.imageCredit ? { imageCredit: r.imageCredit } : {}),
      costPerPortion: round2(approxCost(s.r, data, 1) / req.people),
    };
  }

  const weeks: WeekPlan[] = [];
  for (let w = 1; w <= req.weeks; w++) {
    const days = [];
    for (let d = 1; d <= 7; d++) {
      days.push({
        day: d,
        meals: req.meals
          .map((meal) => slots.find((s) => s.week === w && s.day === d && s.meal === meal))
          .filter((s): s is Slot => !!s)
          .map((s) => ({ meal: s.meal, recipeId: viewId(s) })),
      });
    }
    const pw = costed.perWeek[w - 1];
    weeks.push({ week: w, estimated: w > 1, days, list: pw.list, pantry: pw.pantry, specialty: pw.specialty, total: pw.total, ...(pantryOwned ? { pantryIncluded: false } : {}) });
  }

  if (extraItems.length) {
    weeks[0].list.push(...extraItems);
    weeks[0].total = round2(weeks[0].total + extrasCost);
  }
  if (alcoholItems.length) for (const wk of weeks) { wk.list.push(...alcoholItems.map((x) => ({ ...x }))); wk.total = round2(wk.total + alcoholWeek); }
  const grandTotal = round2(costed.total + extrasCost + alcoholCost);
  if (grandTotal > normalTarget && target > normalTarget)
    notices.push("Ce remplacement utilise une partie de ta marge de sécurité de 5 %. Le total reste dans ton budget.");
  // Garde-fou : jamais au-dessus du budget visé
  if (grandTotal > target + 0.005)
    return { ok: false, reason: "budget", message: `Ce budget ne couvre pas tous tes repas. Avec ${Math.ceil(grandTotal / BUDGET_SAFETY)} $, chacun est prévu.`, minBudget: Math.ceil(grandTotal / BUDGET_SAFETY) };

  let nutrition: Nutrition | undefined;
  if (mp) {
    const days: Nutrition["days"] = [];
    for (let w = 1; w <= req.weeks; w++) {
      for (let d = 1; d <= 7; d++) {
        const sum = { kcal: mp.alcoholKcalDay + mp.extrasDay.kcal, protein: mp.extrasDay.protein, carbs: mp.extrasDay.carbs, fat: mp.extrasDay.fat };
        for (const sl of slots) {
          if (sl.week !== w || sl.day !== d) continue;
          const k = sl.r.portion ?? 1, rr = sl.r.recipe;
          sum.kcal += rr.kcal * k; sum.protein += rr.protein * k; sum.carbs += rr.carbs * k; sum.fat += rr.fat * k;
        }
        const dc = dayComplements.get(`${w}|${d}`) ?? [];
        for (const { c, g } of dc) { sum.kcal += (c.per100.kcal * g) / 100; sum.protein += (c.per100.protein * g) / 100; sum.carbs += (c.per100.carbs * g) / 100; sum.fat += (c.per100.fat * g) / 100; }
        days.push({ week: w, day: d, kcal: Math.round(sum.kcal), protein: Math.round(sum.protein), carbs: Math.round(sum.carbs), fat: Math.round(sum.fat),
          ...(dc.length ? { complements: dc.map(({ c, g }) => `${g} g de ${c.label.toLowerCase()}`).join(" et ") } : {}) });
      }
    }
    const share = req.meals.reduce((n, m) => n + MEAL_SHARE_OF[m], 0);
    const priced = new Set(extraItems.map((x) => x.ingredient));
    // Moyenne par jour de chaque complément, pour le bilan
    const compAvg = new Map<string, number>();
    for (const list of dayComplements.values()) for (const { c, g } of list) compAvg.set(c.label, (compAvg.get(c.label) ?? 0) + g);
    const nDays = req.weeks * 7;
    nutrition = {
      target: mp.grams, share: Math.round(share * 100) / 100, alcohol: mp.alcohol, alcoholKcalPerDay: mp.alcoholKcalDay, days,
      complements: [...compAvg.entries()].map(([label, g]) => ({ label, gramsPerDay: Math.round(g / nDays / 10) * 10 })).filter((x) => x.gramsPerDay > 0),
      extras: mp.extras.map((x) => ({ id: x.id, label: x.label, perDay: x.perDay, unit: x.unit, kcalPerDay: x.kcal, priced: !!x.ingredient && priced.has(x.ingredient) })),
    };
    notices.push(`Diète par macros : les portions sont ajustées pour viser ${mp.target.kcal.toLocaleString("fr-CA")} calories par jour${mp.alcoholKcalDay ? `, dont ${mp.alcoholKcalDay} venant de l’alcool` : ""}. Les quantités de la liste d’épicerie suivent.`);
    // Écart restant sur une macro (plus de 10 %) : on le dit franchement
    const avg = (k: "protein" | "carbs" | "fat") => (days.length ? days.reduce((n, d) => n + d[k], 0) / days.length : 0);
    const gaps = ([["protein", "protéines"], ["carbs", "glucides"], ["fat", "lipides"]] as const)
      .filter(([k]) => Math.abs(avg(k) - mp.grams[k]) > mp.grams[k] * 0.1)
      .map(([k, l]) => `${l} : ${Math.round(avg(k))} g sur ${mp.grams[k]} g`);
    if (edit && (gaps.length || Math.abs(days.reduce((n, d) => n + d.kcal, 0) / nDays - mp.target.kcal) > mp.target.kcal * 0.1))
      return { ok: false, reason: "not_enough_recipes", message: "Aucune alternative trouvée à moins de 10 % de tes objectifs nutritionnels moyens. Menu conservé." };
    if (gaps.length) notices.push(`Ta cible n’est pas tout à fait atteinte (${gaps.join(" ; ")}). Les recettes disponibles et ton budget limitent l’ajustement.`);
    if (share < 0.99) notices.push(`Tes repas planifiés couvrent environ ${Math.round(share * 100)} % de tes calories de la journée ; le reste va aux autres repas et aux collations.`);
  }

  return { ok: true, request: req, weeks, recipes, total: grandTotal, target, generatedAt: new Date().toISOString(), ...(notices.length ? { notices } : {}), ...(nutrition ? { nutrition } : {}), ...(fullBudget ? { fullBudget } : {}) };
}

function scaleDisplay(i: RecipeIngredient, factor: number): string {
  const q = i.qty * factor;
  const nice = q >= 100 ? Math.round(q / 5) * 5 : Math.round(q * 10) / 10;
  const unit = i.unit === "unite" ? "" : ` ${i.unit}`;
  return `${nice}${unit} ${i.name}`.trim();
}

