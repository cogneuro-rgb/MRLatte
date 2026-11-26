import React from "react";
import { Camera } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { usePreference } from "@/lib/preferences";
import { CROSSHAIR_RGBA } from "@/lib/crosshairColors";

// Shift+S (owner, feel test 25 Nov, who asked for Ctrl+S; that already saves
// the workspace): a screenshot with choices. Each choice is remembered and
// applies to this screenshot only; S keeps taking the plain one.
export function ScreenshotOptionsDialog({ open, onClose, onTake }) {
  const [crosshair, setCrosshair] = usePreference("screenshotCrosshair");
  const [colour, setColour] = usePreference("screenshotCrosshairColor");
  const [caption, setCaption] = usePreference("screenshotCaption");
  const [coords, setCoords] = usePreference("screenshotCoords");
  const take = () => { onClose(); onTake({ crosshair, colour, caption, coords }); };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-sm" data-testid="screenshot-options">
        <DialogHeader>
          <DialogTitle>Screenshot</DialogTitle>
          <DialogDescription>Only this picture changes; the viewer stays as it is.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-[13px]">
          <label className="flex items-center justify-between gap-3">
            <span>Crosshair</span>
            <Switch checked={crosshair} onCheckedChange={setCrosshair} label="Crosshair in the screenshot" testId="shot-crosshair" />
          </label>
          {crosshair && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">Its colour</span>
              <div className="flex items-center gap-1.5" role="group" aria-label="Crosshair colour">
                <button type="button" onClick={() => setColour("")} aria-pressed={colour === ""}
                  className={`btn-mini ${colour === "" ? "!bg-panel-active" : ""}`} data-testid="shot-colour-viewer">As now</button>
                {Object.entries(CROSSHAIR_RGBA).map(([name, [r, g, b]]) => (
                  <button key={name} type="button" onClick={() => setColour(name)} aria-pressed={colour === name}
                    title={name} aria-label={name} data-testid={`shot-colour-${name}`}
                    className={`keep-colours h-5 w-5 rounded-full ${colour === name ? "ring-2 ring-foreground ring-offset-2 ring-offset-panel" : "opacity-80 hover:opacity-100"}`}
                    style={{ background: `rgb(${r * 255} ${g * 255} ${b * 255})` }} />
                ))}
              </div>
            </div>
          )}
          <label className="flex items-center justify-between gap-3">
            <span>Caption bar <span className="text-muted-foreground">(scan name and time)</span></span>
            <Switch checked={caption} onCheckedChange={setCaption} label="Caption bar" testId="shot-caption" />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Crosshair coordinates <span className="text-muted-foreground">(MNI, in the caption)</span></span>
            <Switch checked={coords && caption} onCheckedChange={setCoords} disabled={!caption} label="Crosshair coordinates" testId="shot-coords" />
          </label>
        </div>
        <DialogFooter>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" onClick={take} data-testid="shot-take" autoFocus>
            <Camera size={13} /> Take screenshot
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default ScreenshotOptionsDialog;
