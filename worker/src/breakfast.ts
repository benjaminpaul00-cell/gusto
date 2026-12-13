import type { BreakfastCategory } from "../../shared/options";
import { normalize } from "./epiceries";
import { isMeat } from "./meat";

type Dish = { cuisine: string; name: string; ingredients: { name: string }[] };

// Le titre doit désigner le plat principal. « Tortillas aux œufs » n'est pas
// une assiette d'œufs. Vérifier aussi la base réelle dans les ingrédients.
const families = [
  ["gruau aux fruits", /^(gruaux?|porridge|flocons d avoine)\b/, /\b(gruau|avoine)\b/],
  ["smoothie protéiné", /^(smoothies?|frappes?)\b/, /\b(lait|boisson|yogourt|yaourt|bananes?|fruits?|fraises?|bleuets?)\b/],
  ["yogourt aux fruits et granola", /^(yogourts?|yaourts?|granola|parfaits?)\b/, /\b(yogourt|yaourt|granola)\b/],
  ["pain doré", /^(pain dore|pain perdu)\b/, /\bpain\b/],
  ["rôties", /^(roties?|toasts?|tartines?)\b/, /\bpain\b/],
  ["crêpes", /^(crepes?|pancakes?)\b/, /\b(farine|avoine|crepes?)\b/],
  ["gaufres", /^gaufres?\b/, /\b(farine|avoine|gaufres?)\b/],
  ["muffins", /^muffins?\b/, /\b(farine|avoine|muffins?)\b/],
  ["bagels", /^bagels?\b/, /\b(bagels?|farine)\b/],
  ["céréales", /^(muesli|cereales?)\b/, /\b(muesli|cereales?|flocons|avoine)\b/],
  ["pouding de chia", /^(pouding|pudding|graines de chia|chia)\b/, /\bchia\b/],
  ["œufs ou omelette", /^(omelettes?|oeufs?|sandwichs? dejeuner)\b/, /\boeufs?\b/],
] as const;
const categories: Record<BreakfastCategory, typeof families[number][0]> = {
  eggs: "œufs ou omelette", frenchToast: "pain doré", crepes: "crêpes", smoothie: "smoothie protéiné",
  waffles: "gaufres", oats: "gruau aux fruits", yogurt: "yogourt aux fruits et granola", toast: "rôties", muffin: "muffins",
};
export function matchesCategory(r: Dish, category: BreakfastCategory) {
  const family = familyOf(r.name);
  return !!family && family[0] === categories[category] && r.ingredients.some(i => family[2].test(normalize(i.name)));
}

export const breakfastFamilies = families.map(([label]) => label);

function familyOf(name: string) {
  const main = normalize(name).replace(/^bols? (du matin )?(de |aux? |d )?/, "");
  return families.find(([, re]) => re.test(main));
}
export const breakfastFamily = (name: string) => familyOf(name)?.[0];

const sweet = /\b(gruaux?|porridge|smoothies?|yogourts?|yaourts?|granola|muesli|cereales?|chia|avoine|fruits?|parfaits?|frappes?)\b/;
const regional = /\b(riz|nouilles|tortillas?|labne|boulgour|plantains?|curry|tofu|quinoa|piments?|cumin|fenouil|feta|harissa|zaatar|olives|sauce soja|epicee?s?|a la \w+aise|grecque\w*|portugais\w*|marocain\w*|chinois\w*|libanais\w*|vietnamien\w*|thai\w*|mexicain\w*|indien\w*|italien\w*|creole\w*|colombien\w*|peruvien\w*)\b/;

// Seuls les bols simples d'avoine ou de yogourt aux fruits peuvent provenir
// d'autres cuisines. Chaque ingrédient doit appartenir à cette liste.
const fruit = /^(fruits?( de saison)?|bananes?|fraises?|framboises?|bleuets?|pommes?|poires?|peches?|petits fruits|fruits rouges)$/;
const simple = /^(gruau|flocons d avoine|avoine|granola|yogourt( grec)?|yaourt( grec)?|lait( d amande| entier)?|eau|sel|cannelle|miel|sirop d erable|amandes?|noix( de grenoble| de pecan)?|graines de chia)$/;

export function breakfastKind(r: Dish) {
  const n = normalize(r.name);
  const meat = r.ingredients.filter(i => isMeat(i.name));
  if (sweet.test(n) && meat.length) return "incompatible";
  const family = familyOf(n);
  if (!family) return "international";
  const ingredients = r.ingredients.map(i => normalize(i.name));
  if (!ingredients.some(i => family[2].test(i)) || [n, ...ingredients].some(i => regional.test(i))) return "international";
  if (r.cuisine !== "quebecoise") {
    const bowl = family[0] === "gruau aux fruits" || family[0] === "yogourt aux fruits et granola";
    return bowl && ingredients.some(i => fruit.test(i)) && ingredients.every(i => simple.test(i) || fruit.test(i))
      ? "traditional" : "international";
  }
  if (sweet.test(n) && ingredients.some(i => /\b(oignons?|ail|legumes?|epinards?|poivrons?|champignons?|fromage|oeufs?)\b/.test(i)) &&
      /^(bols?|gruaux?|porridge|smoothies?|yogourts?|yaourts?)\b/.test(n)) return "international";
  return meat.every(i => /\b(bacon|jambon|lardons?|saucisses?|cretons)\b/.test(normalize(i.name)))
    ? "traditional" : "international";
}
