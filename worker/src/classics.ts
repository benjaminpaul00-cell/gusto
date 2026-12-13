import type { PlannerRecipe } from "./planner";
import type { DietId, RecipeIngredient, StyleId } from "../../shared/options";
import { STYLE_RULES } from "../../shared/options";

// USDA FoodData Central, SR Legacy, avril 2018. food_nutrient.csv, pour 100 g.
// https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_csv_2018-04.zip
// Identifiant FDC, énergie (1008), protéines (1003), glucides (1005), lipides (1004).
// Références moyennes : lait 2 %, yogourt grec nature sans gras, beurre salé.
const foods = {
  "œuf": [171287, 143.0, 12.56, 0.72, 9.51],
  "lait de coco": [170173, 197, 2.02, 2.81, 21.33], // en conserve
  "lait": [171267, 50.0, 3.3, 4.8, 1.98],
  "beurre": [173410, 717.0, 0.85, 0.06, 81.11],
  "pain blanc": [174924, 266.0, 8.85, 49.42, 3.33],
  "farine": [168936, 364.0, 10.33, 76.31, 0.98],
  "poudre à pâte": [172804, 51.0, 0.1, 24.1, 0.0],
  "flocons d'avoine": [173904, 379.0, 13.15, 67.7, 6.52],
  "yogourt grec": [170894, 59.0, 10.19, 3.6, 0.39],
  "cannelle": [171320, 247.0, 3.99, 80.59, 1.24],
  "sirop d'érable": [169661, 260.0, 0.04, 67.04, 0.06],
  "miel": [169640, 304.0, 0.3, 82.4, 0.0],
  "banane": [173944, 89.0, 1.09, 22.84, 0.33],
  "fraises": [167762, 32.0, 0.67, 7.68, 0.3],
  "pomme": [171688, 52.0, 0.26, 13.81, 0.17],
  "poire": [169118, 57.0, 0.36, 15.23, 0.14],
  "mangue": [169910, 60.0, 0.82, 14.98, 0.38],
  "noix de grenoble": [170187, 654.0, 15.23, 13.71, 65.21],
  "amande": [170567, 579.0, 21.15, 21.55, 49.93],
  "fromage cheddar": [173414, 403.0, 22.87, 3.37, 33.31],
  "champignon": [169251, 22.0, 3.09, 3.26, 0.34],
  "épinards frais": [168462, 23.0, 2.86, 3.63, 0.39],
  "poivron rouge": [170108, 26.0, 0.99, 6.03, 0.3],
  "tomate": [170457, 18.0, 0.88, 3.89, 0.2],
  "oignon jaune": [170000, 40.0, 1.1, 9.34, 0.1],
  "huile d'olive": [171413, 884.0, 0.0, 0.0, 100.0],
} as const;

type Food = keyof typeof foods;
type Amounts = Partial<Record<Food, number>>;
export const classics: PlannerRecipe[] = [];

// Quantités par personne en grammes, sauf les gros œufs (50 g chacun,
// table food_portion, FDC 171287). Les prix viennent du panier habituel.
function add(id: string, name: string, amounts: Amounts, steps: string[], gourmand = false) {
  const ingredients: RecipeIngredient[] = [];
  const totals = [0, 0, 0, 0];
  for (const food of Object.keys(amounts) as Food[]) {
    const qty = amounts[food]!;
    const grams = food === "œuf" ? qty * 50 : qty;
    ingredients.push({ name: food, qty, unit: food === "œuf" ? "unite" : "g" });
    for (let i = 0; i < totals.length; i++) totals[i] += foods[food][i + 1] * grams / 100;
  }
  const [kcal, protein, carbs, fat] = totals.map(Math.round);
  const styles: StyleId[] = ["normal"];
  if (gourmand) styles.push("gourmand");
  if (protein >= STYLE_RULES.proteineMinProteinG) styles.push("proteine");
  if (kcal < STYLE_RULES.legerMaxKcal) styles.push("leger");
  const diets: DietId[] = ["vegetarien"];
  const has = (...list: Food[]) => list.some(f => f in amounts);
  if (!has("noix de grenoble", "amande")) diets.push("sans_noix");
  if (!has("pain blanc", "farine", "flocons d'avoine", "poudre à pâte")) diets.push("sans_gluten");
  if (!has("pain blanc", "lait", "yogourt grec", "beurre", "fromage cheddar")) diets.push("sans_lactose");
  classics.push({ id: "classique-" + id, name, cuisine: "quebecoise", meal: "dejeuner", styles, diets,
    servings: 1, ingredients, steps, kcal, protein, carbs, fat, image: null, meat: false });
}

// Identifiants stables pour les menus enregistrés. La garniture est préparée
// séparément pour conserver les bonnes proportions de pâte et de liquide.
const toppings: [string, string, Amounts, string][] = [
  ["fraise-banane", "aux fraises et à la banane", { fraises: 80, banane: 60 }, "Équeuter les fraises et les couper en quartiers. Peler la banane et la trancher."],
  ["pomme", "aux pommes et à la cannelle", { pomme: 125, cannelle: 1 }, "Évider la pomme, la râper et la mélanger à la cannelle."],
  ["poire", "aux poires et au miel", { poire: 120, miel: 10 }, "Évider la poire, la couper en petits dés et l’enrober de miel."],
  ["mangue", "à la mangue et à la banane", { mangue: 90, banane: 50 }, "Peler les fruits, retirer le noyau de la mangue et couper la chair en morceaux."],
  ["banane", "à la banane et au sirop d’érable", { banane: 100, "sirop d'érable": 12 }, "Peler la banane, la couper en rondelles et verser le sirop d’érable dessus."],
  ["fraise", "aux fraises et à l’érable", { fraises: 140, "sirop d'érable": 15 }, "Équeuter et écraser légèrement les fraises avec le sirop d’érable."],
  ["pomme-poire", "aux pommes et aux poires", { pomme: 70, poire: 70 }, "Évider les fruits, râper la pomme et couper la poire en petits cubes."],
  ["noix", "à la banane et aux noix de Grenoble", { banane: 90, "noix de grenoble": 15 }, "Peler et trancher la banane. Hacher finement les noix."],
  ["amande", "aux fraises et aux amandes", { fraises: 100, amande: 15 }, "Équeuter et trancher les fraises. Hacher finement les amandes."],
];

for (const [id, flavor, fruit, prep] of toppings) {
  const gourmand = !!(fruit["sirop d'érable"] || fruit.miel);
  const serve = "Répartir la garniture sur le dessus et servir.";
  add("dore-" + id, "Pain doré " + flavor, { "pain blanc": 65, œuf: 1, lait: 40, beurre: 5, ...fruit }, [
    prep, "Battre les œufs et le lait dans une assiette creuse. Tremper les tranches de pain des deux côtés.",
    "Faire fondre le beurre à feu moyen. Dorer le pain 3 à 4 minutes par côté jusqu’à ce que le centre soit bien cuit.", serve,
  ], gourmand);
  add("crepe-" + id, "Crêpes minces " + flavor, { farine: 50, œuf: 1, lait: 120, beurre: 5, ...fruit }, [
    prep, "Fouetter les œufs et le lait. Ajouter la farine graduellement et laisser reposer 10 minutes.",
    "Beurrer une poêle à feu moyen. Étaler une petite louche de pâte en couche mince. Cuire 1 à 2 minutes de chaque côté. Répéter avec le reste de la pâte.", serve,
  ], gourmand);
  add("gaufre-" + id, "Gaufres " + flavor, { farine: 55, "poudre à pâte": 3, œuf: 1, lait: 75, beurre: 10, ...fruit }, [
    prep, "Préchauffer le gaufrier. Mélanger la farine et la poudre à pâte. Incorporer le lait, les œufs et le beurre fondu sans trop battre.",
    "Cuire la pâte par portions dans le gaufrier pendant 3 à 5 minutes, jusqu’à ce que les gaufres soient dorées et cuites au centre.", serve,
  ], gourmand);
  add("smoothie-" + id, "Smoothie " + flavor, { "yogourt grec": 170, lait: 130, "flocons d'avoine": 25, ...fruit }, [
    prep, "Mixer le lait et les flocons d’avoine jusqu’à ce que les flocons soient finement broyés.",
    "Ajouter le yogourt et toute la garniture. Mélanger à haute vitesse jusqu’à consistance lisse et servir froid.",
  ], gourmand);
  add("gruau-" + id, "Gruau crémeux " + flavor, { "flocons d'avoine": 50, lait: 220, ...fruit }, [
    prep, "Chauffer le lait à feu moyen jusqu’au premier frémissement. Ajouter les flocons d’avoine.",
    "Laisser mijoter à feu doux de 5 à 8 minutes en remuant souvent. Retirer du feu et laisser épaissir 2 minutes.", serve,
  ], gourmand);
  add("yogourt-" + id, "Yogourt grec et avoine grillée " + flavor, { "yogourt grec": 250, "flocons d'avoine": 35, ...fruit }, [
    prep, "Griller les flocons d’avoine à sec dans une poêle à feu moyen pendant 3 à 5 minutes en remuant. Laisser refroidir.",
    "Répartir le yogourt dans des bols. Ajouter la garniture et parsemer d’avoine grillée au dernier moment.",
  ], gourmand);
  add("rotie-" + id, "Rôties au yogourt " + flavor, { "pain blanc": 65, "yogourt grec": 100, ...fruit }, [
    prep, "Faire griller les tranches de pain jusqu’à ce qu’elles soient croustillantes. Laisser tiédir sur une grille.",
    "Tartiner les rôties de yogourt grec bien épais.", serve,
  ], gourmand);
  add("muffin-" + id, "Muffins maison " + flavor, { farine: 65, "poudre à pâte": 3, œuf: 1, lait: 30, beurre: 12, ...fruit }, [
    prep, "Préchauffer le four à 190 °C. Chemiser des moules à muffins de caissettes en papier.",
    "Mélanger la farine avec la poudre à pâte. Dans un autre bol, fouetter les œufs, le lait et le beurre fondu. Incorporer aux ingrédients secs avec la garniture sans trop mélanger.",
    "Remplir les moules aux trois quarts. Cuire 20 à 25 minutes ou jusqu’à ce qu’un cure-dent inséré au centre ressorte propre. Laisser tiédir.",
  ], gourmand);
}

const omelettes: [string, string, Amounts][] = [
  ["cheddar", "au cheddar", { "fromage cheddar": 30 }],
  ["champignon", "aux champignons et aux oignons", { champignon: 90, "oignon jaune": 25 }],
  ["epinard", "aux épinards et au cheddar", { "épinards frais": 60, "fromage cheddar": 25 }],
  ["poivron", "aux poivrons rouges et aux oignons", { "poivron rouge": 80, "oignon jaune": 30 }],
  ["tomate", "aux tomates et au cheddar", { tomate: 80, "fromage cheddar": 25 }],
  ["jardin", "aux épinards et aux tomates", { "épinards frais": 60, tomate: 80 }],
  ["forestiere", "aux champignons et au cheddar", { champignon: 80, "fromage cheddar": 25 }],
  ["maraichere", "aux tomates et aux poivrons", { tomate: 60, "poivron rouge": 60 }],
  ["duo", "aux champignons et aux épinards", { champignon: 70, "épinards frais": 50 }],
];
for (const [id, flavor, filling] of omelettes) {
  const cheese = !!filling["fromage cheddar"];
  add("omelette-" + id, "Omelette " + flavor, { œuf: 3, "huile d'olive": 5, ...filling }, [
    "Battre les œufs dans un bol." + (cheese ? " Râper le cheddar." : ""),
    id === "cheddar" ? "Chauffer l’huile dans une poêle antiadhésive à feu moyen."
      : "Couper les légumes en petits morceaux. Les faire revenir dans l’huile à feu moyen de 4 à 6 minutes, jusqu’à évaporation du liquide.",
    "Verser les œufs battus et réduire le feu. Soulever délicatement les bords pour laisser passer les œufs encore liquides.",
    (cheese ? "Ajouter le cheddar. " : "") + "Couvrir et cuire jusqu’à ce que les œufs soient complètement pris au centre. Replier et servir.",
  ], cheese);
}

// Plusieurs bases pour ne pas imposer trois emballages (lait, yogourt et
// avoine) à chaque remplacement. Chaque variante a son propre bilan.
const blends: [string, string, Amounts, string][] = [
  ["banane", "à la banane caramélisée", { banane: 160, "sirop d'érable": 10 }, "Peler et trancher la banane. La faire dorer 3 minutes avec le sirop à feu moyen dans une poêle antiadhésive. Laisser refroidir."],
  ["tarte", "façon tarte aux pommes", { pomme: 160, cannelle: 1, "sirop d'érable": 12 }, "Évider et râper la pomme. La faire compoter à couvert 6 minutes avec la cannelle et le sirop. Laisser refroidir."],
  ["duo", "aux bananes et aux fraises givrées", { banane: 120, fraises: 100 }, "Laver et équeuter les fraises. Les congeler en quartiers pendant 2 heures. Peler et couper la banane."],
  ["mangue", "à la mangue et au miel", { mangue: 170, miel: 12 }, "Retirer la peau et le noyau de la mangue. Couper en cubes, ajouter le miel et réfrigérer."],
  ["poire", "aux poires rôties à l’érable", { poire: 170, "sirop d'érable": 12 }, "Évider la poire, la couper en dés et l’enrober de sirop. Rôtir 15 minutes à 190 °C et laisser refroidir."],
  ["pomme-banane", "à la pomme et à la banane glacée", { pomme: 100, banane: 110 }, "Peler et trancher la banane, puis la congeler pendant 2 heures. Évider et râper la pomme."],
  ["banane-poire", "à la poire, banane et cannelle", { poire: 100, banane: 110, cannelle: 1 }, "Évider la poire et peler la banane. Couper les fruits en dés et les mélanger à la cannelle."],
  ["glace", "à la banane givrée", { banane: 180 }, "Peler la banane et la couper en rondelles. Les congeler à plat au moins 2 heures."],
];
for (const [id, flavor, fruit, prep] of blends) {
  const finish = "Mixer à haute vitesse pendant 45 à 60 secondes jusqu’à consistance mousseuse. Servir aussitôt.";
  add("frappe-" + id, "Smoothie au lait " + flavor, { lait: 300, ...fruit }, [
    prep, "Verser le lait froid dans le mélangeur et ajouter les fruits préparés.", finish,
  ], true);
  add("proteine-" + id, "Smoothie protéiné " + flavor, { "yogourt grec": 300, ...fruit }, [
    prep, "Verser le yogourt grec nature dans le mélangeur et ajouter les fruits. Délayer avec un peu d’eau froide au besoin.", finish,
  ], true);
  add("coco-" + id, "Smoothie au lait de coco " + flavor, { "lait de coco": 110, ...fruit }, [
    prep, "Remuer le lait de coco en conserve. Le verser dans le mélangeur avec les fruits et un peu d’eau froide.", finish,
  ], true);
}
