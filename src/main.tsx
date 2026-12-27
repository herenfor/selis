import "./ui/elevationTokens.css";
import "./styles.css";
import { bootstrapApp } from "./appBootstrap";
import { applyUiMotion, readUiMotion } from "./ui/motionPreference";
import { applyScreenInsets, readScreenInsets } from "./ui/screenInsets";
import { installMenuEdgeFades } from "./ui/scrollEdgeFade";
import { installBrowserContextMenuPolicy } from "./platform/browserContextMenu";
import { installDomHaptics } from "./features/haptics";
import { initExtensionsRuntime } from "./features/extensions";
import { CHROME_PRESS_SELECTOR, installPressFeedback } from "./ui/controls/pressFeedback";

// Before the first paint, so reduced-motion and user safe-area insets never flash.
applyUiMotion(readUiMotion());
applyScreenInsets(readScreenInsets());

const root = document.getElementById("root");
if (root) {
  installBrowserContextMenuPolicy(document);
  // Quiet buttons and chrome touch controls show a press the moment a finger lands (quietButton.css).
  installPressFeedback(document, { selector: CHROME_PRESS_SELECTOR });
  // Declarative outcome haptics ([data-haptic]); installs zero listeners on desktop/unsupported hosts.
  installDomHaptics(document);
  // Community Extension Pack v1 runtime (themes + Safe Mode Ctrl+Shift+Alt+0 escape hatch).
  initExtensionsRuntime(document);
  void bootstrapApp(root);
  // Scrolling menus fade the edge that still hides content (global menu rule).
  installMenuEdgeFades(root);
}
