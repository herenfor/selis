const chapters = [
  ["雾中的渡口", "天还没亮，渡口的茶棚已经生起了火。老人把一只白瓷碗放在桌上，碗里映着桥洞外的一点晨光。远岸只有一抹浅灰，仿佛被水洇开的墨。", "船靠岸的时候，没有人说话。缆绳从木桩上滑过，一只水鸟沿着船舷低低飞去。我在衣袋里摸到那张折了四折的信纸，才记起今天是回乡的日子。"],
  ["旧街的书店", "沿石阶走到坡顶，书店仍在老地方。门上换了新漆，那枚铜铃却还是旧的，推开门，清脆的声响在一排排木架之间绕了很久。", "老板从柜台下取出一册薄薄的游记。翻到山寺那一页，夹在里面的枫叶只剩下金褐色的脉络，像一幅没有标明地名的地图。"],
  ["山间来信", "午后的雨从山背后赶来，先落在瓦上，继而落进院子。屋檐下晾着刚洗过的蓝布，风一吹，满墙的光影便有了海浪的形状。", "信里没有日期，只说等到桂花开了，就沿溪边的小路往北走。那里有一座石桥，桥头的老树下，年年都会长出新的蕨草。"],
];
const extra = ["钟声从很远的地方传来，隔着一层薄雾，听上去比记忆里要轻。那些以为早已忘记的事情，也随着声音一件件浮现。", "我合上笔记本，在窗前坐了一会儿。风把书页翻回开头，阳光正好落在第一行字上。窗外的行人渐渐多了，街角有人在卖新摘的果子。"];
const font = '"Noto Serif CJK SC", "Songti SC", "Yu Mincho", serif';
const ink = "#40372c", muted = "#927857";

/** A small fixed-cell CJK typesetter shared by the live DOM and the prewarmed bitmap.
 * Never rasterize the DOM, and never create an incoming texture. */
function compose(page: number, width: number, height: number, vertical: boolean, target: HTMLElement | CanvasRenderingContext2D) {
  const [title, ...paragraphs] = chapters[page % chapters.length];
  const size = Math.max(14, Math.min(23, Math.round(width / 23)));
  const margin = width * 0.088;
  const ctx = target instanceof CanvasRenderingContext2D ? target : null;
  const dom = target instanceof HTMLElement ? target : null;
  const line = (text: string, x: number, y: number, px: number, down: boolean, color = ink, ruby?: string) => {
    if (dom) {
      const el = document.createElement("p");
      Object.assign(el.style, { left: `${x}px`, top: `${y}px`, color, font: `${px}px/1 ${font}`,
        writingMode: down ? "vertical-rl" : "horizontal-tb" });
      if (ruby) {
        const word = document.createElement("ruby"), rt = document.createElement("rt");
        rt.textContent = ruby;
        word.append(text, rt);
        el.append(word);
      } else el.textContent = text;
      dom.append(el);
    }
    if (ctx) {
      ctx.font = `${px}px ${font}`;
      ctx.fillStyle = color;
      ctx.textBaseline = "middle";
      if (down) {
        Array.from(text).forEach((ch, i) => ctx.fillText(ch, x, y + px * (i + 0.5)));
      } else ctx.fillText(text, x, y + px / 2);
      if (ruby) line(ruby, down ? x + px : x + px * 0.25, down ? y + px * 0.25 : y - px / 2, px / 2, down, muted);
    }
  };
  line("旅  行  手  帖     /     S E L I S", margin, height * .048, 12, false, muted);
  line(`—   ${page + 1}   —`, width / 2 - 22, height * .935, 12, false, muted);
  const top = height * .13;
  const start = vertical ? width - margin - size * 1.6 : top;
  const point = (across: number, along = 0): [number, number] => vertical
    ? [start - across, top + along] : [margin + along, start + across];
  line(title, ...point(0), Math.round(size * 1.55), vertical);
  line("木漏日", ...point(size * 2.9), size, vertical, muted, "こもれび");
  line("の中を歩く", ...point(size * 2.9, size * 3), size, vertical, muted);
  const count = Math.floor((vertical ? height * .76 : width - 2 * margin) / size);
  const limit = vertical ? width - 2 * margin - size : height * .76;
  let across = size * 5.2;
  for (const paragraph of [...paragraphs, ...extra, ...paragraphs]) {
    const text = `　　${paragraph}`;
    for (let i = 0; i < text.length && count > 0; i += count) {
      if (across + size > limit) return;
      line(text.slice(i, i + count), ...point(across), size, vertical);
      across += size * 1.78;
    }
    across += size * .55;
  }
}

export function preparePages(next: HTMLElement, index: number, vertical: boolean, pixelWidth: number, pixelHeight: number) {
  const { clientWidth: width, clientHeight: height } = next;
  next.replaceChildren();
  compose(index + 1, width, height, vertical, next);
  const snapshot = document.createElement("canvas");
  snapshot.width = pixelWidth;
  snapshot.height = pixelHeight;
  const ctx = snapshot.getContext("2d")!;
  ctx.scale(pixelWidth / width, pixelHeight / height);
  ctx.fillStyle = "#faf4e6";
  ctx.fillRect(0, 0, width, height);
  compose(index, width, height, vertical, ctx);
  return snapshot;
}
