// Runs once when the server starts: checks every connected inbox every 2 minutes for as long as the
// server is running, whether or not anyone has the app open (like TRUEREVO's Vercel cron did).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.VERCEL) return; // on Vercel the "inbox-sync" schedule in vercel.json does this (functions don't stay running)
  const { runIngestion } = await import("@/lib/ingest");
  const tick = () => runIngestion().catch((e) => console.error("[inbox] sync failed:", e instanceof Error ? e.message : e));
  setTimeout(tick, 5_000);
  setInterval(tick, 120_000);
}
