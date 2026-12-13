import { normalize } from "./epiceries";
import { isMeat } from "./meat";

type Dish = { name: string; ingredients: { name: string }[] };

// Les familles servent aussi à détecter les lacunes de la banque historique.
const families = [
  ["gruau aux fruits", /\b(gruaux?|porridge|avoine)\b/],
  ["smoothie protéiné", /\b(smoothies?|frappes?)\b/],
  ["yogourt aux fruits et granola", /\b(yogourts?|yaourts?|granola|parfaits?)\b/],
  ["rôties", /\b(roties?|toasts?|pain dore|pain perdu|tartines?)\b/],
  ["crêpes ou gaufres", /\b(crepes?|pancakes?|gaufres?)\b/],
  ["muffins", /\bmuffins?\b/],
  ["bagels", /\bbagels?\b/],
  ["céréales", /\b(muesli|cereales?)\b/],
  ["pouding de chia", /\bchia\b/],
  ["œufs ou omelette", /\b(omelettes?|oeufs?|frittatas?|sandwichs? dejeuner|dejeuner proteine)\b/],
] as const;
export const breakfastFamilies = families.map(([label]) => label);

export function breakfastFamily(name: string) {
  const n = normalize(name);
  return families.find(([, re]) => re.test(n))?.[0];
}

// Un œuf dans un plat de riz ou une crêpe salée régionale ne suffit pas
// pour en faire un déjeuner classique. Garder ces plats dans leur cuisine.
const regional = /\b(riz|nouilles|congee|tacos?|chilaquiles|shakshuka|chakchouka|arepas?|burritos?|pho|pitas?|labne|boulgour|plantains?|curry|tofu|quinoa|piments?|marocain\w*|chinois\w*|libanais\w*|vietnamien\w*|thai\w*|mexicain\w*|indien\w*|italien\w*)\b/;
const sweet = /\b(gruaux?|porridge|smoothies?|yogourts?|yaourts?|granola|muesli|cereales?|chia|avoine|fruits?|parfaits?|frappes?)\b/;
export function breakfastKind(r: Dish) {
  const n = normalize(r.name);
  const meat = r.ingredients.filter(i => isMeat(i.name));
  if (sweet.test(n) && meat.length) return "incompatible";
  if (!breakfastFamily(n) || regional.test(n)) return "international";
  if (/\b(crepes?|gruaux?|porridge|gaufres?)\b/.test(n) && /\b(legumes?|epinards?|epices?|herbes?)\b/.test(n)) return "international";
  return meat.every(i => /\b(bacon|jambon|lardons?|saucisses?|cretons|pancetta)\b/.test(normalize(i.name)))
    ? "traditional" : "international";
}
