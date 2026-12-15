import { isTauri } from "@chestnut/storage-adapters";

/** Browser dev fallback; desktop uses a file the NSIS uninstaller removes. */
const LOCAL_KEY = "chestnut.onboardingDone";

async function invokeCommand<T>(cmd: string): Promise<T> {
  const { invoke } = await import(/* @vite-ignore */ "@tauri-apps/api/core");
  return invoke<T>(cmd);
}

export async function isOnboardingDone(): Promise<boolean> {
  if (!isTauri()) return localStorage.getItem(LOCAL_KEY) === "1";
  try {
    return await invokeCommand<boolean>("onboarding_done");
  } catch (err) {
    console.warn("[Chestnut] onboarding_done failed:", err);
    return true;
  }
}

export async function markOnboardingDone(): Promise<void> {
  if (!isTauri()) {
    localStorage.setItem(LOCAL_KEY, "1");
    return;
  }
  try {
    await invokeCommand<void>("onboarding_mark_done");
  } catch (err) {
    console.warn("[Chestnut] onboarding_mark_done failed:", err);
  }
}
