// Exécution : npm test (dans /worker)
import assert from "node:assert/strict";
import { planMenu, replacementOptions, type PlannerData, type PlannerRecipe, type StoreProduct, type IngredientInfo } from "../src/planner";
import type { PlanRequest } from "../../shared/options";

const products = new Map<string, StoreProduct[]>();
const ingredients = new Map<string, IngredientInfo>();
const addProduct = (name: string, price: number, sizeQty: number, sizeUnit: "g" | "ml" | "unite", section: string, opts: Partial<IngredientInfo> = {}, regular?: number) => {
  products.set(name, [...(products.get(name) ?? []), { ingredient: name, store: "maxi", productName: name.toUpperCase(), sizeQty, sizeUnit, price, regularPrice: regular ?? price, discounted: regular !== undefined }]);
  ingredients.set(name, { name, section, pantry: false, unitWeightG: null, homemade: null, specialty: null, ...opts });
};

addProduct("riz", 4, 2000, "g", "Épicerie");
addProduct("poulet", 12, 1000, "g", "Viandes", {}, 16);
addProduct("oignon", 3, 1360, "g", "Fruits et légumes", { unitWeightG: 150 });
addProduct("persil", 1.5, 1, "unite", "Fruits et légumes", { unitWeightG: 60 });
addProduct("ail", 2, 200, "g", "Fruits et légumes");
addProduct("huile", 6, 1000, "ml", "Épicerie", { pantry: true });
addProduct("lentilles", 3, 900, "g", "Épicerie");
ingredients.set("épis", {
  name: "épis", section: "Épicerie", pantry: false, unitWeightG: null, specialty: null,
  homemade: { yieldQty: 250, yieldUnit: "ml", steps: ["Mixer."], ingredients: [
    { name: "persil", qty: 1, unit: "unite" }, { name: "ail", qty: 30, unit: "g" }, { name: "huile", qty: 60, unit: "ml" },
  ] },
});
ingredients.set("djon djon", { name: "djon djon", section: "Épicerie", pantry: false, unitWeightG: null, homemade: null, specialty: { where: "épicerie haïtienne", priceMax: 9, sizeQty: 30, sizeUnit: "g" } });

const R = (id: string, cuisine: string, ings: PlannerRecipe["ingredients"]): PlannerRecipe => ({
  id, name: id, cuisine, meal: "souper", styles: ["normal"], diets: [], servings: 4, ingredients: ings, steps: ["Cuire."], kcal: 600, protein: 25, carbs: 60, fat: 20, meat: true, image: null,
});
const recipes = [
  R("poulet-riz", "quebecoise", [{ name: "poulet", qty: 600, unit: "g" }, { name: "riz", qty: 300, unit: "g" }, { name: "oignon", qty: 1, unit: "unite" }, { name: "huile", qty: 30, unit: "ml" }]),
  R("lentilles", "quebecoise", [{ name: "lentilles", qty: 400, unit: "g" }, { name: "oignon", qty: 2, unit: "unite" }, { name: "huile", qty: 15, unit: "ml" }]),
  R("poulet-epis", "haitienne", [{ name: "poulet", qty: 800, unit: "g" }, { name: "épis", qty: 60, unit: "ml" }, { name: "riz", qty: 300, unit: "g" }]),
  R("riz-djon", "haitienne", [{ name: "riz", qty: 400, unit: "g" }, { name: "djon djon", qty: 20, unit: "g" }]),
];
const data: PlannerData = { recipes, ingredients, products };
const base: PlanRequest = { store: "maxi", meals: ["souper"], weeks: 2, people: 4, cuisines: ["quebecoise", "haitienne"], styles: ["normal"], diets: [], budget: 300, onlyStore: false };

// 1. Budget confortable : plan valide, jamais au-dessus de la cible
let res = planMenu(base, data, () => null);
assert.equal(res.ok, true);
if (res.ok) {
  assert.ok(res.total <= res.target, `total ${res.total} > cible ${res.target}`);
  assert.equal(res.weeks.length, 2);
  assert.equal(res.weeks[0].days.length, 7);
  assert.ok(res.weeks[0].pantry.some((p) => p.ingredient === "huile"), "huile au garde-manger en semaine 1");
  assert.ok(Object.values(res.recipes).some((r) => r.homemade.length > 0), "épis fait maison");
  console.log("✔ plan valide :", res.total, "$ pour une cible de", res.target, "$");
}

// 2. Budget serré : soit un menu complet sous la cible, soit un refus avec un budget minimum qui fonctionne
const filled = (r: Extract<typeof res, { ok: true }>) => r.weeks.reduce((a, w) => a + w.days.reduce((b, d) => b + d.meals.length, 0), 0);
for (const budget of [150, 120, 100, 90, 80, 70, 60, 40, 20]) {
  res = planMenu({ ...base, budget }, data, () => null);
  if (!res.ok) {
    assert.equal(res.reason, "budget", `budget ${budget} : refus pour une autre raison`);
    assert.ok(res.minBudget && res.minBudget > budget, `budget ${budget} : budget minimum absent ou trop bas`);
    const retry = planMenu({ ...base, budget: res.minBudget }, data, () => null);
    assert.ok(retry.ok && filled(retry) === 14, `budget ${budget} : le budget minimum ${res.minBudget} $ ne donne pas un menu complet`);
    console.log(`✔ budget ${budget} $ → refusé, budget minimum ${res.minBudget} $ (menu complet)`);
    continue;
  }
  assert.equal(filled(res), 14, `budget ${budget} : des repas sont laissés vides`);
  {
    assert.ok(res.total <= res.target, `budget ${budget}: ${res.total} > ${res.target}`);
    const n = res.weeks.reduce((a, w) => a + w.days.reduce((b, d) => b + d.meals.length, 0), 0);
    for (const w of res.weeks) {
      const counts = new Map<string, number>();
      for (const d of w.days) for (const m of d.meals) counts.set(m.recipeId, (counts.get(m.recipeId) ?? 0) + 1);
      assert.ok(Math.max(0, ...counts.values()) <= 7, `budget ${budget} : un plat revient plus de 7 fois dans la semaine`); // budget d'abord : jusqu'à chaque jour
    }
    console.log(`✔ budget ${budget} $ → ${res.total} $, ${n} repas${res.notices ? " (avis : " + res.notices.length + ")" : ""}`);
  }
}

// 3. Budget minuscule : jamais de repas libre, on propose le budget minimum
res = planMenu({ ...base, budget: 10, people: 20 }, data, () => null);
assert.equal(res.ok, false);
if (!res.ok) { assert.ok(res.minBudget && res.minBudget > 10); console.log("✔ budget minuscule → refusé :", res.message); }

// 3 bis. Chaque repas contient viande, volaille, poisson ou fruits de mer ; les œufs ne comptent pas
{
  const M = (id: string, ings: PlannerRecipe["ingredients"], diets: PlannerRecipe["diets"] = []): PlannerRecipe => ({ ...R(id, "quebecoise", ings), meat: undefined, diets });
  const meatData: PlannerData = { ...data, recipes: [
    M("omelette", [{ name: "œuf", qty: 8, unit: "unite" }, { name: "oignon", qty: 1, unit: "unite" }], ["vegetarien"]),
    M("lentilles-veg", [{ name: "lentilles", qty: 400, unit: "g" }, { name: "oignon", qty: 1, unit: "unite" }], ["vegetarien"]),
    M("poulet-riz-2", [{ name: "poulet", qty: 600, unit: "g" }, { name: "riz", qty: 300, unit: "g" }]),
    M("poulet-oignon", [{ name: "poulet", qty: 500, unit: "g" }, { name: "oignon", qty: 2, unit: "unite" }]),
  ] };
  const r1 = planMenu({ ...base, weeks: 1, budget: 400, cuisines: ["quebecoise"] }, meatData, () => null);
  assert.ok(r1.ok, "menu avec viande");
  if (r1.ok) assert.ok(Object.keys(r1.recipes).every((id) => id.startsWith("poulet")), "un plat sans viande s'est glissé dans le menu");
  const r2 = planMenu({ ...base, weeks: 1, budget: 400, cuisines: ["quebecoise"], diets: ["vegetarien"] }, meatData, () => null);
  assert.ok(r2.ok && Object.keys(r2.recipes).every((id) => !id.startsWith("poulet")), "menu végétarien : pas de viande");
  console.log("✔ viande à chaque repas (œufs exclus), sauf menu végétarien");
}

// 4. « Seulement mon épicerie » exclut le djon djon
res = planMenu({ ...base, onlyStore: true }, data, () => null);
assert.equal(res.ok, true);
if (res.ok) { assert.ok(!res.recipes["riz-djon"]); assert.equal(res.weeks[0].specialty.length, 0); console.log("✔ seulement mon épicerie : aucune épicerie spécialisée"); }

// 5. Cuisine sans recettes encore : d'autres cuisines, avec un avis
res = planMenu({ ...base, cuisines: ["grecque"] }, data, () => null);
assert.equal(res.ok, true);
if (res.ok) { assert.ok(res.notices?.some((n) => n.includes("grecque"))); console.log("✔ cuisine pas encore prête → autres cuisines :", res.notices![0]); }

// 5b. Deux cuisines choisies : les deux sont présentes dans la semaine
res = planMenu({ ...base, weeks: 1, budget: 300 }, data, () => null);
if (res.ok) {
  const cs = new Set(res.weeks[0].days.flatMap((d) => d.meals.map((m) => res.ok && res.recipes[m.recipeId].cuisine)));
  assert.ok(cs.has("quebecoise") && cs.has("haitienne"), "les deux cuisines");
  console.log("✔ deux cuisines choisies → les deux au menu");
}

// 6. Les semaines 2+ utilisent le prix régulier (poulet 16 $ au lieu de 12 $)
res = planMenu({ ...base, budget: 1000 }, data, () => null);
if (res.ok) {
  const w1 = res.weeks[0].list.find((i) => i.ingredient === "poulet");
  const w2 = res.weeks[1].list.find((i) => i.ingredient === "poulet");
  if (w1 && w2) { assert.equal(w1.unitPrice, 12); assert.equal(w2.unitPrice, 16); console.log("✔ semaine 2 au prix régulier"); }
}
// 7. Plusieurs formats : pour une petite quantité, le petit format coûte moins cher que le gros sac
{
  const p2 = new Map(products);
  p2.set("ail", [
    { ingredient: "ail", productName: "AIL EN VRAC 1 KG", sizeQty: 1000, sizeUnit: "g", price: 30, regularPrice: 30, discounted: false },
    { ingredient: "ail", productName: "AIL 115 G", sizeQty: 115, sizeUnit: "g", price: 4.99, regularPrice: 4.99, discounted: false },
  ]);
  const one: PlannerRecipe = R("ail-seul", "grecque", [{ name: "ail", qty: 10, unit: "g" }, { name: "riz", qty: 300, unit: "g" }]);
  const r7 = planMenu({ ...base, cuisines: ["grecque"], weeks: 1, budget: 200 }, { ...data, recipes: [one], products: p2 }, () => null);
  assert.ok(r7.ok);
  if (r7.ok) {
    const ail = r7.weeks[0].list.find((i) => i.ingredient === "ail")!;
    assert.equal(ail.product, "AIL 115 G");
    assert.equal(ail.total, 4.99);
    console.log("✔ petit format choisi pour une petite quantité (4,99 $ au lieu de 30 $)");
  }
}
// 8. Variété : avec assez de recettes, aucune répétition sur la période (2 semaines → 14 plats différents)
{
  const many: PlannerRecipe[] = Array.from({ length: 16 }, (_, k) =>
    R(`plat-${k}`, k % 2 ? "quebecoise" : "haitienne", [{ name: "riz", qty: 200 + k * 10, unit: "g" }, { name: "oignon", qty: 1, unit: "unite" }]));
  const r8 = planMenu({ ...base, weeks: 2, budget: 400 }, { ...data, recipes: many }, () => null);
  assert.ok(r8.ok);
  if (r8.ok) {
    const names = r8.weeks.flatMap((w) => w.days.flatMap((d) => d.meals.map((m) => m.recipeId)));
    assert.equal(new Set(names).size, names.length, "aucune recette répétée");
    console.log("✔ 14 repas, 14 plats différents");
  }
}
// 9. Plusieurs épiceries : chaque article vient de la bannière la moins chère
{
  const multi = new Map<string, StoreProduct[]>([...products].map(([k, v]) => [k, [...v]]));
  multi.get("riz")!.push({ ingredient: "riz", store: "superc", productName: "RIZ SUPER C", sizeQty: 2000, sizeUnit: "g", price: 2.5, regularPrice: 2.5, discounted: false });
  const r9 = planMenu({ ...base, stores: ["maxi", "superc"], weeks: 1 }, { ...data, products: multi }, () => null);
  assert.ok(r9.ok);
  if (r9.ok) {
    const riz = r9.weeks[0].list.find((i) => i.ingredient === "riz");
    assert.equal(riz?.store, "superc", "le riz vient de Super C, moins cher");
    assert.equal(r9.weeks[0].list.find((i) => i.ingredient === "oignon")?.store, "maxi");
    console.log("✔ plusieurs épiceries : riz chez Super C, oignons chez Maxi");
  }
}
// 10. Spéciaux : les recettes au poulet en rabais passent devant
{
  const mix: PlannerRecipe[] = Array.from({ length: 16 }, (_, k) => k % 2
    ? R("poulet-" + k, "quebecoise", [{ name: "poulet", qty: 500 + k * 10, unit: "g" }, { name: "riz", qty: 200, unit: "g" }])
    : R("lentilles-" + k, "quebecoise", [{ name: "lentilles", qty: 300 + k * 10, unit: "g" }, { name: "oignon", qty: 1, unit: "unite" }]));
  const r10 = planMenu({ ...base, weeks: 1, specialsOnly: true, budget: 400 }, { ...data, recipes: mix }, () => null);
  assert.ok(r10.ok);
  if (r10.ok) {
    const ids = r10.weeks[0].days.flatMap((d) => d.meals.map((m) => m.recipeId));
    assert.ok(ids.every((id) => id.startsWith("poulet")), "seulement des recettes au poulet (en rabais) : " + ids.join(", "));
    console.log("✔ spéciaux : menu bâti avec le poulet en rabais");
  }
}
console.log("Tests de base réussis.");

// Édition d'un menu complet, avec les mêmes produits et prix de test.
import type { MealId, PlanEdit, PlanResponse } from "../../shared/options";
import { requestPlan } from "../../apps/web/src/api";
import { buildIcs } from "../../apps/web/src/export/ics";
import { breakfastFamily, breakfastKind } from "../src/breakfast";

type Menu = Extract<PlanResponse, { ok: true }>;
const noImage = () => null;
const bases = ["avoine", "œuf", "banane", "pain"];
for (const ingredient of bases) addProduct(ingredient, 4, 1000, "g", "Déjeuner");
const breakfastRecipes = ["Gruau aux fruits", "Omelette", "Smoothie", "Rôties", "Soup joumou", "Akasan"].map((name, i): PlannerRecipe => ({
  ...R(name, i < 4 ? "quebecoise" : "haitienne", [{ name: bases[i] ?? "riz", unit: "g", qty: i === 0 ? 800 : 100 }]),
  meal: "dejeuner", meat: false, diets: ["vegetarien", "sans_gluten"],
}));
const lunchRecipes = recipes.slice(0, 3).map((r): PlannerRecipe => ({ ...r, meal: "diner", id: "midi-" + r.id, name: "midi-" + r.name }));
const bank = { ...data, recipes: [...breakfastRecipes, ...lunchRecipes, ...recipes] };
const request: PlanRequest = { ...base, meals: ["dejeuner", "diner", "souper"], budget: 2000 };
function success(r: PlanResponse): Menu {
  assert.ok(r.ok, JSON.stringify(r.ok ? "" : r));
  return r;
}
const slotsOf = (p: Menu) => p.weeks.flatMap(w => w.days.flatMap(d => d.meals.map(m => ({
  ...m, week: w.week, day: d.day, portion: p.recipes[m.recipeId].portion,
}))));
function editOf(p: Menu, meal: MealId, week?: number, day?: number): PlanEdit {
  return { meal, week, day, pantryOwned: false, slots: slotsOf(p) };
}
for (const name of ["Gruau au poulet", "Smoothie", "Pouding de chia", "Yogourt avec granola"]) {
  assert.equal(breakfastKind({ cuisine: "quebecoise", name, ingredients: [{ name: "poulet" }] }), "incompatible");
}
for (const name of ["Crêpes chinoises aux légumes", "Œufs à la libanaise", "Riz aux œufs", "Omelette marocaine"]) {
  assert.equal(breakfastKind({ cuisine: "quebecoise", name, ingredients: [] }), "international");
}
for (const name of ["Œufs au jambon", "Omelette au bacon"]) {
  assert.equal(breakfastKind({ cuisine: "quebecoise", name, ingredients: [{ name: "œufs" }, { name: "bacon" }] }), "traditional");
}
// Faux positifs reproduits à partir de menus de production.
for (const [name, cuisine, ...ingredients] of [
  ["Msemen au œuf épicé", "marocaine", "œuf", "farine"],
  ["Tortillas aux œufs et haricots noirs", "mexicaine", "œuf", "haricot noir"],
  ["Œufs brouillés crémeux au yaourt grec et fenouil", "grecque", "œuf", "yaourt grec", "fenouil"],
  ["Omelette grecque", "grecque", "œufs", "fromage feta"],
  ["Pain doré sauté au cumin et miel", "libanaise", "pain blanc", "cumin moulu", "miel"],
  ["Crêpe de patate douce et fromage", "colombienne", "farine", "patate douce"],
  ["Omelette", "quebecoise", "œufs", "curry"],
  ["Gruau aux fruits", "grecque", "avoine", "pomme", "sauce soja"],
]) {
  assert.equal(breakfastKind({ cuisine, name, ingredients: ingredients.map(name => ({ name })) }), "international", name);
}
for (const [name, cuisine, ...ingredients] of [
  ["Bols du matin aux flocons d'avoine", "quebecoise", "flocons d'avoine", "bananes"],
  ["Yogourt grec aux noix et miel", "grecque", "yogourt grec", "poire", "noix", "miel"],
  ["Bol de gruau aux fruits et aux noix", "portugaise", "gruau", "banane", "fraises", "lait", "noix"],
  ["Omelette au jambon et cheddar", "quebecoise", "œufs", "jambon", "cheddar"],
  ["Pain doré à l’érable", "quebecoise", "pain blanc", "œuf", "sirop d’érable"],
]) {
  assert.equal(breakfastKind({ cuisine, name, ingredients: ingredients.map(name => ({ name })) }), "traditional", name);
}
console.log("✔ spécialités régionales exclues, classiques québécois et bols simples conservés");
const menu = success(planMenu(request, bank, noImage));
for (const breakfast of [undefined, "traditional", "international", "mixed"] as const) {
  const p = success(planMenu({ ...request, breakfast, meals: ["dejeuner"], diets: breakfast ? ["vegetarien"] : [] }, bank, noImage));
  const kinds = new Set(Object.values(p.recipes).map(breakfastKind));
  assert.deepEqual(kinds, new Set(breakfast === "mixed" ? ["traditional", "international"] : [breakfast ?? "traditional"]));
}
assert.equal(planMenu({ ...request, meals: ["dejeuner"], diets: ["sans_noix"] }, bank, noImage).ok, false);
console.log("✔ déjeuners sans viande, trois préférences, ancienne requête et restrictions");
const original = JSON.stringify(menu);
for (const meal of request.meals) {
  for (const [week, day] of [[2, 4], [1, undefined], [undefined, undefined]] as const) {
    const edit = editOf(menu, meal, week, day);
    const result = success(planMenu(request, bank, noImage, edit));
    const after = slotsOf(result);
    assert.equal(after.length, 42);
    edit.slots.forEach((sl, i) => {
      if (sl.meal === meal && (!week || sl.week === week) && (!day || sl.day === day)) {
        assert.notEqual(sl.recipeId, after[i].recipeId);
      } else {
        assert.deepEqual(after[i], sl);
        assert.deepEqual(result.recipes[sl.recipeId], menu.recipes[sl.recipeId]);
      }
    });
    let total = 0;
    for (const w of result.weeks) {
      const grams = w.days.flatMap(d => d.meals).reduce((n, m) =>
        n + (bank.recipes.find(r => r.id === m.recipeId)!.ingredients.find(i => i.name === "riz")?.qty ?? 0), 0);
      assert.equal(w.list.filter(i => i.ingredient === "riz").length, 1);
      assert.equal(w.list.find(i => i.ingredient === "riz")!.packages, Math.ceil(grams / 2000));
      assert.equal([...w.list, ...w.pantry, ...w.specialty].reduce((n, i) => n + i.packages * i.unitPrice, 0), w.total);
      total += w.total;
    }
    assert.equal(result.total, total);
    assert.ok(total <= result.target);
    const ics = buildIcs(result, { start: new Date(2026, 11, 14), meals: true, shopping: true });
    assert.equal(ics.match(/BEGIN:VEVENT/g)?.length, 44);
    assert.ok(ics.includes(result.recipes[after[0].recipeId].name));
  }
}
console.log("✔ 9 éditions ciblées, autres repas identiques, riz partagé, emballages, budget et calendrier");
const singleBank = { ...bank, recipes: breakfastRecipes.slice(0, 1) };
const single = success(planMenu({ ...request, meals: ["dejeuner"] }, singleBank, noImage));
assert.equal(planMenu(single.request, singleBank, noImage, editOf(single, "dejeuner", 1, 1)).ok, false);
assert.equal(planMenu({ ...request, budget: 1 }, bank, noImage, editOf(menu, "diner", 1, 1)).ok, false);
assert.equal(planMenu(request, bank, noImage, editOf(menu, "diner", 5)).ok, false);
assert.equal(JSON.stringify(menu), original);
console.log("✔ aucun remplacement partiel si alternative absente, budget dépassé ou semaine invalide");

const macroRequest = { ...request, macros: { kcal: 1800, protein: 19, carbs: 46, fat: 35 } };
const macroMenu = success(planMenu(macroRequest, bank, noImage));
const changed = success(planMenu(macroRequest, bank, noImage, editOf(macroMenu, "dejeuner", 1, 1)));
assert.deepEqual(slotsOf(changed).slice(1), slotsOf(macroMenu).slice(1));
for (const d of changed.nutrition!.days) {
  for (const key of ["kcal", "protein", "carbs", "fat"] as const) {
    const day = slotsOf(changed).filter(s => s.week === d.week && s.day === d.day);
    assert.equal(d[key], Math.round(day.reduce((n, s) => n + changed.recipes[s.recipeId][key]! * s.portion!, 0)));
    assert.ok(Math.abs(d[key] - changed.nutrition!.target[key]) <= changed.nutrition!.target[key] * 0.1);
  }
}
console.log("✔ portions conservées et bilan nutritionnel recalculé sur 14 jours");
const savedFetch = globalThis.fetch;
try {
  globalThis.fetch = async () => { throw new Error("offline"); };
  const failure = await requestPlan(request, editOf(menu, "souper"));
  assert.ok(!failure.ok && failure.message.includes("Connexion"));
} finally {
  globalThis.fetch = savedFetch;
}
console.log("✔ échec réseau signalé");

// Le même bouton doit parcourir les choix avant de revenir à un plat écarté.
{
  const recent: string[] = [];
  let current = menu;
  for (let i = 0; i < 3; i++) {
    const edit = editOf(current, "dejeuner", 1, 1);
    const next = success(planMenu(request, bank, noImage, { ...edit, recent }));
    recent.push(edit.slots[0].recipeId);
    assert.ok(!recent.includes(slotsOf(next)[0].recipeId));
    assert.deepEqual(slotsOf(next).slice(1), slotsOf(current).slice(1));
    current = next;
  }
  assert.equal(new Set([...recent, slotsOf(current)[0].recipeId]).size, 4);
  console.log("✔ trois remplacements de suite, quatre plats distincts, 41 repas inchangés");
}

// Sept omelettes utilisent un emballage. Le remplacement par un smoothie
// ajoute un deuxième emballage, pile au plafond de 8 $ de ce panier de test.
{
  const [omelette, smoothie] = breakfastRecipes.slice(1, 3);
  const req: PlanRequest = { ...request, weeks: 1, meals: ["dejeuner"], budget: 8 };
  const saved = success(planMenu(req, { ...bank, recipes: [omelette] }, noImage));
  const options = { ...bank, recipes: [omelette, smoothie] };
  const edit = editOf(saved, "dejeuner", 1, 1);
  const declined = planMenu(req, options, noImage, edit);
  assert.ok(!declined.ok && declined.reason === "budget" && declined.canUseReserve);
  const accepted = success(planMenu(req, options, noImage, { ...edit, useReserve: true }));
  assert.equal(accepted.total, req.budget);
  assert.equal(accepted.weeks[0].list.length, 2);
  assert.deepEqual(slotsOf(accepted).slice(1), slotsOf(saved).slice(1));
  const over = planMenu({ ...req, budget: 7.99 }, options, noImage, { ...edit, useReserve: true });
  assert.ok(!over.ok && over.reason === "budget" && !over.canUseReserve);
  console.log("✔ marge de sécurité sur choix explicite, refus dès un cent de dépassement");
}

{
  const original = JSON.stringify(menu);
  for (const meal of request.meals) {
    const edit = editOf(menu, meal, 2, 3);
    const choices = replacementOptions(request, bank, noImage, edit);
    assert.ok(choices.ok && choices.options.length >= 2 && choices.options.length <= 4);
    const names = new Set<string>();
    for (const { plan, recipeId, usesReserve } of choices.options) {
      const name = plan.recipes[recipeId].name;
      assert.ok(!names.has(name));
      names.add(name);
      assert.ok(!usesReserve && plan.total <= plan.target);
      const after = slotsOf(plan);
      edit.slots.forEach((s, i) => {
        if (s.week === 2 && s.day === 3 && s.meal === meal) {
          assert.equal(after[i].recipeId, recipeId);
          assert.notEqual(s.recipeId, recipeId);
        } else assert.deepEqual(after[i], s);
      });
    }
  }
  assert.equal(JSON.stringify(menu), original);
  assert.equal(replacementOptions(request, bank, noImage, editOf(menu, "souper")).ok, false);
  assert.equal(replacementOptions(single.request, singleBank, noImage, editOf(single, "dejeuner", 1, 1)).ok, false);
  const macros = replacementOptions(macroRequest, bank, noImage, editOf(macroMenu, "dejeuner", 1, 1));
  assert.ok(macros.ok && macros.options.every(o => o.plan.nutrition && o.plan.total <= o.plan.target));
  console.log("✔ choix distincts, aucun changement avant confirmation, 41 repas protégés et macros recalculées");
}

import { classics } from "../src/classics";
import { matchesCategory } from "../src/breakfast";
import { BREAKFAST_CATEGORIES, type BreakfastCategory } from "../../shared/options";
{
  assert.equal(new Set(classics.map(r => r.id)).size, classics.length);
  for (const r of classics) {
    assert.equal(breakfastKind(r), "traditional", r.name);
    for (const i of r.ingredients) {
      if (!products.has(i.name)) addProduct(i.name, 2, 1000, "g", "Test", { unitWeightG: 50 });
      if (i.unit === "unite") ingredients.get(i.name)!.unitWeightG = 50;
    }
  }
  const expanded = { ...bank, recipes: [...bank.recipes, ...classics] };
  const edit = editOf(menu, "dejeuner", 1, 1);
  for (const category of Object.keys(BREAKFAST_CATEGORIES) as BreakfastCategory[]) {
    const result = replacementOptions(request, expanded, noImage, { ...edit, category });
    assert.ok(result.ok, category);
    assert.equal(result.options.length, 6, category);
    const names = new Set<string>();
    for (const { plan, recipeId } of result.options) {
      const r = plan.recipes[recipeId];
      assert.ok(matchesCategory(r, category), r.name);
      names.add(r.name);
      assert.notEqual(recipeId, edit.slots[0].recipeId);
      assert.deepEqual(slotsOf(plan).slice(1), edit.slots.slice(1));
      assert.ok(plan.total <= request.budget);
    }
    assert.equal(names.size, 6);
  }
  assert.equal(replacementOptions(request, expanded, noImage, { ...editOf(menu, "diner", 1, 2), category: "eggs" }).ok, false);
  assert.equal(replacementOptions(request, expanded, noImage, { ...edit, category: "unknown" as BreakfastCategory }).ok, false);
  const limited = { ...expanded, recipes: [...bank.recipes, ...classics.filter(r => r.id === "classique-dore-pomme")] };
  const few = replacementOptions(request, limited, noImage, { ...edit, category: "frenchToast" });
  assert.ok(few.ok && few.options.length === 1);
  assert.equal(replacementOptions({ ...request, budget: 1 }, expanded, noImage, { ...edit, category: "eggs" }).ok, false);
  console.log("✔ neuf catégories, six choix distincts chacune, budget et 41 autres repas conservés, banque limitée");
}

{
  const expanded = { ...bank, recipes: [...bank.recipes, ...classics] };
  const edit = { ...editOf(menu, "dejeuner", 1, 1), category: "smoothie" as const };
  for (const style of ["gourmand", "proteine"] as const) {
    const result = replacementOptions({ ...request, styles: [style] }, expanded, noImage, edit);
    assert.ok(result.ok);
    assert.equal(result.options.length, 6);
    for (const o of result.options) {
      assert.ok(o.plan.recipes[o.recipeId].styles.includes(style));
      assert.deepEqual(slotsOf(o.plan).slice(1), edit.slots.slice(1));
      assert.ok(o.plan.total <= request.budget);
    }
  }
  const strict: PlanRequest = { ...request, styles: ["gourmand"] };
  const saved = success(planMenu({ ...strict, meals: ["dejeuner"], diets: ["sans_lactose", "sans_gluten"] }, expanded, noImage));
  const target = { ...editOf(saved, "dejeuner", 1, 1), category: "smoothie" as const };
  const safe = replacementOptions(saved.request, expanded, noImage, target);
  assert.ok(safe.ok && safe.options.length === 6);
  for (const o of safe.options) {
    assert.ok(saved.request.diets.every(d => classics.find(r => r.id === o.recipeId)!.diets.includes(d)));
  }
  console.log("✔ six smoothies gourmands, protéinés ou sans lactose et sans gluten selon le profil");
  const pancakes = { ...edit, category: "crepes" as const };
  const normalCrepes = { ...expanded, recipes: expanded.recipes.filter(r =>
    !matchesCategory(r, "crepes") || !r.styles.includes("gourmand")) };
  const blocked = replacementOptions(strict, normalCrepes, noImage, pancakes);
  assert.ok(!blocked.ok && blocked.canTryOtherStyles && blocked.message.includes("Gourmand"));
  const retry = replacementOptions(strict, normalCrepes, noImage, { ...pancakes, otherStyles: true });
  assert.ok(retry.ok && retry.options.length === 6);
  assert.deepEqual(retry.options[0].plan.request.styles, strict.styles);
  const restricted = replacementOptions(saved.request, expanded, noImage, { ...target, category: "crepes", otherStyles: true });
  assert.ok(!restricted.ok && restricted.message.includes("Sans gluten") && !restricted.canTryOtherStyles);
  const expensive = replacementOptions({ ...strict, budget: 1 }, expanded, noImage, { ...pancakes, otherStyles: true });
  assert.ok(!expensive.ok && expensive.reason === "budget" && expensive.message.includes("de plus"));
  console.log("✔ autres genres sur demande seulement, restrictions et budget préservés, refus expliqués");
}

{
  const expanded = { ...bank, recipes: [...bank.recipes, ...classics] };
  const profile: PlanRequest = { ...request, weeks: 4, styles: ["gourmand"], budget: 4000 };
  const varied = success(planMenu(profile, expanded, noImage));
  const refresh = success(planMenu(profile, expanded, noImage, editOf(varied, "dejeuner", 2)));
  for (const plan of [varied, refresh]) {
    for (const week of plan.weeks) {
      const families = week.days.map(d => breakfastFamily(plan.recipes[d.meals[0].recipeId].name));
      assert.equal(new Set(families).size, 7, families.join(", "));
      assert.ok(families.filter(f => f === "pain doré").length <= 1);
    }
    assert.ok(plan.total <= plan.target);
  }
  const locked = (p: Menu) => slotsOf(p).filter(s => s.week !== 2 || s.meal !== "dejeuner");
  assert.deepEqual(locked(refresh), locked(varied));
  const small = { ...bank, recipes: classics.filter(r => /^classique-(dore|gruau|gaufre)-/.test(r.id)) };
  const limited = success(planMenu({ ...profile, meals: ["dejeuner"], weeks: 1 }, small, noImage));
  const types = slotsOf(limited).map(s => breakfastFamily(limited.recipes[s.recipeId].name));
  assert.equal(new Set(types).size, 3);
  assert.ok(types.every((t, i) => !i || t !== types[i - 1]));
  console.log("✔ sept familles par semaine sur quatre semaines, régénération ciblée et alternance en banque réduite");
}

{
  // Les sept variantes de pain doré sont les moins chères. Les autres
  // familles proposent chacune une version moins coûteuse que la première.
  const options: PlannerRecipe[] = [];
  for (const [title, ingredient] of [["Pain doré", "pain blanc"], ["Crêpes", "farine"], ["Gaufres", "farine"],
    ["Gruau", "flocons d'avoine"], ["Smoothie", "lait"], ["Yogourt", "yogourt grec"], ["Rôties", "pain blanc"]]) {
    for (let n = 0; n < (title === "Pain doré" ? 7 : 2); n++) {
      const qty = title === "Pain doré" ? 40 : n ? 100 : 1000;
      options.push({ ...R(title + " " + n, "quebecoise", [{ name: ingredient, unit: "g", qty }]), meal: "dejeuner", meat: false });
    }
  }
  const tight = success(planMenu({ ...request, weeks: 1, meals: ["dejeuner"], budget: 11 }, { ...bank, recipes: options }, noImage));
  assert.ok(tight.total <= tight.target);
  assert.equal(new Set(slotsOf(tight).map(s => breakfastFamily(tight.recipes[s.recipeId].name))).size, 7);
  console.log("✔ sept familles même après réduction du budget et regroupement des emballages");
}

{
  const choices = classics.filter(r => /^(classique-)(dore|crepe|gaufre|muffin|rotie|gruau|yogourt)-(poire|banane)$/.test(r.id));
  const p = success(planMenu({ ...request, weeks: 1, meals: ["dejeuner"], styles: ["gourmand"] },
    { ...bank, recipes: choices }, noImage));
  const fruit = slotsOf(p).map(s => p.recipes[s.recipeId].name.includes("poires") ? "poire" : "banane");
  assert.ok(fruit.every((f, i) => !i || f !== fruit[i - 1]));
  assert.equal(new Set(slotsOf(p).map(s => breakfastFamily(p.recipes[s.recipeId].name))).size, 7);
  console.log("✔ alternance des fruits entre sept familles de déjeuners gourmands");
}
