import type { PlanEdit, PlanRequest, PlanResponse } from "../../../shared/options";

const API = (process.env.EXPO_PUBLIC_API_URL?.trim() || "https://api.mongusto.ca").replace(/\/$/, "");

/** Budget minimum vérifié par le serveur pour ces choix (null si inconnu). */
export async function requestMinimum(req: PlanRequest, signal?: AbortSignal, onError?: (message: string) => void): Promise<{ min: number; full: number } | null> {
  try {
    const res = await fetch(`${API}/api/plan/minimum`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req), signal });
    const j = (await res.json()) as { ok: boolean; message?: string; minBudget?: number; fullBudget?: number };
    if (!j.ok) onError?.(j.message || "Calcul impossible pour ces choix.");
    return j.ok && j.minBudget ? { min: j.minBudget, full: Math.max(j.minBudget, j.fullBudget ?? j.minBudget) } : null;
  } catch {
    onError?.("Connexion impossible. Vérifie ta connexion et réessaie.");
    return null;
  }
}

export async function requestPlan(req: PlanRequest, edit?: PlanEdit): Promise<PlanResponse> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(`${API}/api/plan${edit ? "/edit" : ""}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...req, edit }),
      signal: controller.signal,
    });
    const result = await res.json() as PlanResponse;
    if (!result || typeof result.ok !== "boolean" || (!res.ok && result.ok) || (!result.ok && !result.message)) throw new Error();
    return result;
  } catch {
    return { ok: false, reason: "invalid", message: "Connexion impossible. Vérifiez votre connexion Internet et réessayez." };
  } finally {
    clearTimeout(timeout);
  }
}
