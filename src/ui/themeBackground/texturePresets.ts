import type { ThemeTexturePresetId } from "../../config/customThemeBackground";
import { isDarkPaper, type CustomThemeColors } from "../../config/customThemes";

function svgDataUri(svg: string): string {
  return `url("data:image/svg+xml,${encodeURIComponent(svg.replace(/\s+/g, " ").trim())}")`;
}

/**
 * Generates crisp, zero-network, theme-adaptive SVG textures for custom theme
 * presets (#65). Every pattern derives its strokes/washes from the theme's own
 * foreground and accent so light, sepia, and dark themes all blend naturally.
 */
export function buildPresetTextureImage(
  presetId: ThemeTexturePresetId,
  colors: CustomThemeColors,
): { readonly cssImage: string; readonly tileSize?: string } {
  const dark = isDarkPaper(colors.background);
  const ink = colors.foreground;
  const accent = colors.accent;

  switch (presetId) {
    case "paper": {
      const a = dark ? 0.24 : 0.18;
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160' viewBox='0 0 160 160'>
        <filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='3' stitchTiles='stitch'/>
        <feColorMatrix type='saturate' values='0'/></filter>
        <rect width='160' height='160' filter='url(#n)' opacity='${a}'/>
        <g stroke='${ink}' stroke-opacity='${dark ? 0.14 : 0.10}' stroke-width='0.6' fill='none'>
          <path d='M12 24c18-3 34 4 50 1M94 58c16 3 32-4 52 2M18 112c22 4 38-3 60 1M86 140c18-2 36 3 56-1'/>
        </g>
      </svg>`;
      return { cssImage: svgDataUri(svg), tileSize: "160px 160px" };
    }
    case "linen": {
      const s1 = dark ? 0.22 : 0.16;
      const s2 = dark ? 0.14 : 0.10;
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>
        <g stroke='${ink}' fill='none'>
          <path d='M0 4h24M0 12h24M0 20h24' stroke-opacity='${s1}' stroke-width='0.7'/>
          <path d='M4 0v24M12 0v24M20 0v24' stroke-opacity='${s2}' stroke-width='0.7'/>
          <path d='M0 8h24M8 0v24' stroke-opacity='${s2 * 0.7}' stroke-width='0.45'/>
        </g>
      </svg>`;
      return { cssImage: svgDataUri(svg), tileSize: "24px 24px" };
    }
    case "inkwash": {
      const a1 = dark ? 0.34 : 0.24;
      const a2 = dark ? 0.24 : 0.18;
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='640' height='640' viewBox='0 0 640 640' preserveAspectRatio='none'>
        <defs>
          <radialGradient id='g1' cx='16%' cy='14%' r='52%'>
            <stop offset='0%' stop-color='${accent}' stop-opacity='${a1}'/>
            <stop offset='100%' stop-color='${accent}' stop-opacity='0'/>
          </radialGradient>
          <radialGradient id='g2' cx='86%' cy='82%' r='56%'>
            <stop offset='0%' stop-color='${ink}' stop-opacity='${a2}'/>
            <stop offset='100%' stop-color='${ink}' stop-opacity='0'/>
          </radialGradient>
          <radialGradient id='g3' cx='78%' cy='20%' r='36%'>
            <stop offset='0%' stop-color='${accent}' stop-opacity='${a2 * 0.75}'/>
            <stop offset='100%' stop-color='${accent}' stop-opacity='0'/>
          </radialGradient>
        </defs>
        <rect width='640' height='640' fill='url(#g1)'/>
        <rect width='640' height='640' fill='url(#g2)'/>
        <rect width='640' height='640' fill='url(#g3)'/>
      </svg>`;
      return { cssImage: svgDataUri(svg) };
    }
    case "dotgrid": {
      const a = dark ? 0.32 : 0.26;
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='22' height='22' viewBox='0 0 22 22'>
        <circle cx='11' cy='11' r='1.15' fill='${ink}' fill-opacity='${a}'/>
      </svg>`;
      return { cssImage: svgDataUri(svg), tileSize: "22px 22px" };
    }
    case "washi": {
      const s = dark ? 0.24 : 0.18;
      const sa = dark ? 0.22 : 0.16;
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='140' height='140' viewBox='0 0 140 140'>
        <g fill='none' stroke-linecap='round'>
          <path d='M8 18q16-6 30 4M74 12q22 10 38-2M26 62q18 8 34-6M92 56q14-10 34 2M10 108q24-8 42 5M68 102q20 12 46-4M104 126q12-6 26 2' stroke='${ink}' stroke-opacity='${s}' stroke-width='0.9'/>
          <path d='M48 34q12 10 4 22M114 30q-8 14 4 24M38 86q10-12 22-4M82 78q14 8 8 20' stroke='${accent}' stroke-opacity='${sa}' stroke-width='0.8'/>
        </g>
      </svg>`;
      return { cssImage: svgDataUri(svg), tileSize: "140px 140px" };
    }
  }
}
