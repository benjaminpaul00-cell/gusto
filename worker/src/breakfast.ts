import { normalize } from "./epiceries";
import { isMeat } from "./meat";

const sweet = /\b(gruaux?|porridge|smoothies?|yogourts?|yaourts?|granola|muesli|cereales?|chia|avoine|bols? de fruits?|parfaits?|frappes?)\b/;
const classic = /\b(omelettes?|oeufs?|roties?|toasts?|crepes?|pancakes?|gaufres?|muffins?|bagels?|pain dore|pain perdu|tartines?|sandwichs? dejeuner|dejeuner proteine|frittatas?)\b/;
type Dish = { name: string; ingredients: { name: string }[] };

// La banque historique ne contient pas de catégorie de déjeuner.
export function breakfastKind(r: Dish) {
  const name = normalize(r.name);
  const meat = r.ingredients.filter(i => isMeat(i.name));
  if (sweet.test(name) && meat.length) return "incompatible";
  if (/\b(riz|nouilles|congee|tacos?|chilaquiles|shakshuka|chakchouka|arepas?|burritos?|pho)\b/.test(name)) return "international";
  if (sweet.test(name) || classic.test(name)) {
    if (meat.every(i => /\b(bacon|jambon|lardons?|saucisses?|cretons|pancetta)\b/.test(normalize(i.name)))) return "traditional";
  }
  return "international";
}
