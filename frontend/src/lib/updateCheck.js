import { toast } from "sonner";
import { getPref, writePref } from "@/lib/preferences";

const VERSION = process.env.REACT_APP_VERSION || "";

// Preferences ▸ Notifications ▸ Tell me about new versions (public/updateCheck.js
// does the asking, in the desktop app only). It only says a release exists,
// with a link to its page; nothing is downloaded. At start-up each version is
// announced once (updateSeen); "Check now" always answers.
export async function checkForUpdate({ manual = false } = {}) {
  const ask = window.mrlatte?.checkForUpdate;
  if (!ask) {
    if (manual) toast.info("Only the desktop app checks for new versions");
    return;
  }
  const r = await ask().catch((e) => ({ latest: null, error: e?.message }));
  if (r?.latest) {
    if (!manual && getPref("updateSeen") === r.latest) return;
    writePref("updateSeen", r.latest);
    toast.info(`MRLatte ${r.latest} is out`, {
      description: VERSION ? `You have ${VERSION}. Nothing is installed by itself.` : "Nothing is installed by itself.",
      action: { label: "Release page", onClick: () => window.open(r.url, "_blank", "noopener") },
      duration: 20000,
    });
  } else if (manual) {
    if (r?.error) toast.error("Couldn't reach GitHub to check", { description: r.error });
    else toast.success(`You have the latest version${VERSION ? ` (${VERSION})` : ""}`);
  }
}
