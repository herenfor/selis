import { computeRadarGeometry, MIN_REVIEW_DIMENSIONS } from "../../core/bookReview/presets";
import type { BookReviewDimension } from "../../core/bookReview/types";
import { BOOK_FONT, measureWith, UI_FONT } from "./shareCardBody";
import {
  isLatinText,
  shareCardPalette,
  shareCardSize,
  SHARE_CARD_WIDTH,
  SHARE_LONG_MAX_HEIGHT,
  SHARE_LONG_MIN_HEIGHT,
  type ShareCardPalette,
} from "./shareCardModel";
import { drawBrand, drawCover, roundRect, type ShareCardAssets, type ShareCardContext } from "./shareCardRenderer";
import { ellipsize, fitText, fittedBlockSize, type FitResult } from "./shareLayout";
import type { ReviewCardContent, ReviewCardOptions } from "./reviewCardModel";

export type ReviewCardContext = ShareCardContext &
  Pick<CanvasRenderingContext2D, "stroke" | "arc"> & {
    strokeStyle: CanvasRenderingContext2D["strokeStyle"];
    lineWidth: number;
    globalAlpha: number;
  };

export interface ReviewCardDrawResult {
  width: number;
  height: number;
  truncated: boolean;
}

interface ReviewCardPlan {
  W: number;
  H: number;
  cq: number;
  pad: number;
  contentW: number;
  palette: ShareCardPalette;
  cover: CanvasImageSource | null;
  headerH: number;
  titleLines: FitResult;
  displayTitle: string;
  hang: number;
  infoX: number;
  titleMaxW: number;
  radarDims: readonly BookReviewDimension[];
  radarRadius: number;
  radarBlockH: number;
  commentFit: FitResult | null;
  quoteFit: FitResult | null;
  quoteOmitted: boolean;
  tags: readonly string[];
  tagsH: number;
  footerH: number;
}

const COMMENT_LH = 1.68;
const COMMENT_PARAGRAPH_GAP = 0.55;
const QUOTE_LH = 1.58;

function drawStarPolygon(
  ctx: ReviewCardContext,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  fill: string,
  stroke?: string,
) {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1, outerR * 0.12);
    ctx.stroke();
  }
  ctx.restore();
}

function drawRatingStarsRow(
  ctx: ReviewCardContext,
  rightX: number,
  cy: number,
  rating: number,
  starR: number,
  palette: ShareCardPalette,
) {
  const starCount = 5;
  const filledStars = Math.round(rating / 2);
  const gap = starR * 2.55;
  const startX = rightX - (starCount - 1) * gap - starR;
  for (let i = 0; i < starCount; i += 1) {
    const cx = startX + i * gap;
    const isFilled = i < filledStars;
    drawStarPolygon(
      ctx,
      cx,
      cy,
      starR,
      starR * 0.44,
      isFilled ? palette.accent : "transparent",
      isFilled ? undefined : palette.muted,
    );
  }
}

function drawRadarChart(
  ctx: ReviewCardContext,
  dimensions: readonly BookReviewDimension[],
  cx: number,
  cy: number,
  radius: number,
  cq: number,
  palette: ShareCardPalette,
) {
  const count = dimensions.length;
  if (count < MIN_REVIEW_DIMENSIONS) return;
  const labelOffset = 4.2 * cq;
  const ringLevels = [0.25, 0.5, 0.75, 1];

  ctx.save();
  // Guide rings
  for (const level of ringLevels) {
    const ringPts = computeRadarGeometry(count, cx, cy, radius * level, 0);
    ctx.beginPath();
    ringPts.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    });
    ctx.closePath();
    ctx.strokeStyle = palette.rule;
    ctx.lineWidth = level === 1 ? Math.max(1.5, 0.2 * cq) : Math.max(1, 0.14 * cq);
    ctx.stroke();
  }

  // Axis spokes
  const outerPts = computeRadarGeometry(count, cx, cy, radius, labelOffset);
  for (const pt of outerPts) {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(pt.x, pt.y);
    ctx.strokeStyle = palette.rule;
    ctx.lineWidth = Math.max(1, 0.14 * cq);
    ctx.stroke();
  }

  // Data polygon fill + stroke
  const scores = dimensions.map((d) => d.score);
  const dataPts = computeRadarGeometry(count, cx, cy, radius, labelOffset, scores);
  ctx.beginPath();
  dataPts.forEach((pt, idx) => {
    if (idx === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  });
  ctx.closePath();
  ctx.save();
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = palette.accent;
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = Math.max(2, 0.32 * cq);
  ctx.stroke();

  // Vertex dots
  for (const pt of dataPts) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, Math.max(3, 0.55 * cq), 0, Math.PI * 2);
    ctx.fillStyle = palette.accent;
    ctx.fill();
  }

  // Axis labels + numeric score
  const labelPx = 2.6 * cq;
  ctx.font = `500 ${labelPx}px ${UI_FONT}`;
  ctx.textBaseline = "middle";
  outerPts.forEach((pt, index) => {
    const dim = dimensions[index];
    const cos = Math.cos(pt.angle);
    if (Math.abs(cos) < 0.18) ctx.textAlign = "center";
    else ctx.textAlign = cos > 0 ? "left" : "right";
    ctx.fillStyle = palette.fg;
    ctx.fillText(`${dim.label} · ${dim.score}`, pt.labelX, pt.labelY);
  });
  ctx.restore();
}

function formatReviewQuote(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[「『“"《]/.test(trimmed)) return trimmed;
  return `「${trimmed}」`;
}

function planReviewCard(
  ctx: ReviewCardContext,
  content: ReviewCardContent,
  options: ReviewCardOptions,
  assets: ShareCardAssets,
): ReviewCardPlan {
  const W = SHARE_CARD_WIDTH;
  const cq = W / 100;
  const long = options.ratio === "long";
  const compactSquare = options.ratio === "1:1";
  const pad = compactSquare ? 7.2 * cq : 8.5 * cq;
  const contentW = W - pad * 2;
  const palette = shareCardPalette(options.template, "yellow", assets.coverTone);
  const cover = options.showCover ? assets.cover ?? null : null;

  const coverW = 13.5 * cq;
  const coverH = coverW * 1.48;
  const hasRating = typeof content.review.rating === "number";
  let infoX = pad;
  if (cover) infoX += coverW + 3.4 * cq;
  const scoreBlockW = hasRating ? 22 * cq : 0;
  const titleMaxW = W - pad - scoreBlockW - infoX - (hasRating ? 2 * cq : 0);

  const titlePx = 4.3 * cq;
  const metaPx = 2.75 * cq;
  const bgmPx = 2.35 * cq;
  const rawTitle = content.bookTitle.trim();
  const displayTitle = isLatinText(rawTitle) ? rawTitle : `《${rawTitle}》`;
  const hang = displayTitle.startsWith("《") ? titlePx * 0.42 : 0;
  ctx.font = `600 ${titlePx}px ${BOOK_FONT}`;
  const titleLines = fitText({
    text: displayTitle,
    lineLength: Math.max(8 * cq, titleMaxW + hang),
    blockSize: titlePx * 1.32 * 2.2,
    lineHeight: 1.32,
    maxPx: titlePx,
    minPx: 3.4 * cq,
    measure: measureWith(ctx, `600 {px}px ${BOOK_FONT}`),
    ellipsis: "…",
  });

  const renderedTitleLines = Math.min(2, titleLines.lines.length);
  const hasMeta = Boolean(content.author?.trim() || (options.showTags && content.readingTimeLabel?.trim()));
  const hasBangumi = Boolean(content.review.bangumi?.subjectId);
  let leftHeaderH = 0.6 * cq + renderedTitleLines * (titleLines.fontPx * 1.32);
  if (hasMeta) leftHeaderH += 0.8 * cq + metaPx * 1.45;
  if (hasBangumi) leftHeaderH += 0.5 * cq + bgmPx * 1.35;
  const rightHeaderH = hasRating ? 16.5 * cq : 0;
  const headerH = Math.max(cover ? coverH : 15 * cq, leftHeaderH, rightHeaderH);

  const footerH = 4.6 * cq;
  const ruleTopOffset = 2.2 * cq;
  const bodyStartAfterRule = compactSquare ? 2.6 * cq : 3.2 * cq;
  const topToBody = pad + headerH + ruleTopOffset + bodyStartAfterRule;
  const footerRuleGap = 2.4 * cq;
  const belowBody = footerRuleGap + 1.6 * cq + footerH + pad * 0.85;

  const commentText = content.review.comment.trim();
  const quoteText = options.showQuote ? (content.review.featuredQuote?.trim() ?? "") : "";

  const radarDims =
    options.showRadar && (content.review.dimensions?.length ?? 0) >= MIN_REVIEW_DIMENSIONS
      ? content.review.dimensions!
      : [];
  const radarRadius = radarDims.length > 0
    ? (compactSquare ? (commentText ? 10.4 * cq : 13.0 * cq) : 17.0 * cq)
    : 0;
  const radarBlockH = radarDims.length > 0
    ? radarRadius * 2 + (compactSquare ? 9.6 * cq : 12.0 * cq)
    : 0;

  const tags = options.showTags ? (content.review.tags ?? []).slice(0, 6) : [];
  const tagsH = tags.length > 0 ? 5.2 * cq : 0;

  const commentPxMax = long ? 4.0 * cq : compactSquare ? 3.5 * cq : 4.3 * cq;
  const commentPxMin = long ? 4.0 * cq : compactSquare ? 2.8 * cq : 3.0 * cq;
  const quotePx = compactSquare ? 2.75 * cq : 3.1 * cq;

  const commentMeasure = measureWith(ctx, `{px}px ${BOOK_FONT}`, isLatinText(commentText) ? 0 : 0.015);
  const quoteMeasure = measureWith(ctx, `{px}px ${BOOK_FONT}`);

  const radarAfterGap = radarBlockH > 0 ? (compactSquare ? 1.8 * cq : 2.6 * cq) : 0;
  const commentAfterGapBase = compactSquare ? 2.4 * cq : 3.4 * cq;
  const quoteAfterGapBase = compactSquare ? 2.2 * cq : 3.0 * cq;

  let H = shareCardSize(options.ratio).height;
  let commentFit: FitResult | null = null;
  let quoteFit: FitResult | null = null;
  let quoteOmitted = false;

  if (long) {
    const sectionGaps =
      radarAfterGap
      + (commentText && (quoteText || tagsH > 0) ? commentAfterGapBase : 0)
      + (quoteText && tagsH > 0 ? quoteAfterGapBase : 0);
    if (commentText) {
      commentFit = fitText({
        text: commentText,
        lineLength: contentW,
        blockSize: SHARE_LONG_MAX_HEIGHT,
        lineHeight: COMMENT_LH,
        paragraphGap: COMMENT_PARAGRAPH_GAP,
        maxPx: commentPxMax,
        minPx: commentPxMin,
        stepPx: Math.max(1, 0.2 * cq),
        measure: commentMeasure,
        ellipsis: "……",
      });
    }
    if (quoteText) {
      quoteFit = fitText({
        text: formatReviewQuote(quoteText),
        lineLength: contentW - 3.6 * cq,
        blockSize: SHARE_LONG_MAX_HEIGHT * 0.35,
        lineHeight: QUOTE_LH,
        maxPx: quotePx,
        minPx: quotePx,
        measure: quoteMeasure,
        ellipsis: "…",
      });
    }
    const commentH = commentFit ? fittedBlockSize(commentFit, COMMENT_LH, COMMENT_PARAGRAPH_GAP) : 0;
    const quoteH = quoteFit ? fittedBlockSize(quoteFit, QUOTE_LH, 0) : 0;
    const wanted = Math.ceil(topToBody + radarBlockH + commentH + quoteH + tagsH + sectionGaps + belowBody);
    H = Math.min(SHARE_LONG_MAX_HEIGHT, Math.max(SHARE_LONG_MIN_HEIGHT, wanted));
  }

  if (!long) {
    const baseRoom = Math.max(0, H - topToBody - belowBody - radarBlockH - radarAfterGap - tagsH);
    const minCommentTwoLines = commentPxMin * COMMENT_LH * 2;
    const minQuoteLine = quotePx * QUOTE_LH;
    const canKeepQuoteWithComment =
      !commentText || baseRoom >= minCommentTwoLines + minQuoteLine + commentAfterGapBase + (tagsH > 0 ? quoteAfterGapBase : 0);

    const useQuote = Boolean(quoteText && canKeepQuoteWithComment);
    if (quoteText && !useQuote) quoteOmitted = true;

    const sectionGaps =
      (commentText && (useQuote || tagsH > 0) ? commentAfterGapBase : 0)
      + (useQuote && tagsH > 0 ? quoteAfterGapBase : 0);
    const bodyBudget = Math.max(0, baseRoom - sectionGaps);

    if (useQuote && bodyBudget >= minQuoteLine) {
      const quoteRoom = commentText
        ? Math.min(bodyBudget * 0.3, quotePx * QUOTE_LH * 4.0)
        : bodyBudget;
      quoteFit = fitText({
        text: formatReviewQuote(quoteText),
        lineLength: contentW - 3.6 * cq,
        blockSize: Math.max(minQuoteLine, quoteRoom),
        lineHeight: QUOTE_LH,
        maxPx: quotePx,
        minPx: quotePx,
        measure: quoteMeasure,
        ellipsis: "…",
      });
    }
    const quoteH = quoteFit ? fittedBlockSize(quoteFit, QUOTE_LH, 0) : 0;
    const remainingForComment = Math.max(0, bodyBudget - quoteH);
    if (commentText && remainingForComment >= commentPxMin * COMMENT_LH) {
      commentFit = fitText({
        text: commentText,
        lineLength: contentW,
        blockSize: remainingForComment,
        lineHeight: COMMENT_LH,
        paragraphGap: COMMENT_PARAGRAPH_GAP,
        maxPx: commentPxMax,
        minPx: commentPxMin,
        stepPx: Math.max(1, 0.2 * cq),
        measure: commentMeasure,
        ellipsis: "……",
      });
    }
  }

  return {
    W,
    H,
    cq,
    pad,
    contentW,
    palette,
    cover,
    headerH,
    titleLines,
    displayTitle,
    hang,
    infoX,
    titleMaxW,
    radarDims,
    radarRadius,
    radarBlockH,
    commentFit,
    quoteFit,
    quoteOmitted,
    tags,
    tagsH,
    footerH,
  };
}

function drawReviewCardWithPlan(
  ctx: ReviewCardContext,
  content: ReviewCardContent,
  options: ReviewCardOptions,
  plan: ReviewCardPlan,
  makePath: (d: string) => Path2D,
): ReviewCardDrawResult {
  const {
    W, H, cq, pad, contentW, palette, cover, headerH, titleLines, hang, infoX, titleMaxW,
    radarDims, radarRadius, radarBlockH, commentFit, quoteFit, quoteOmitted, tags, footerH,
  } = plan;
  const compactSquare = options.ratio === "1:1";

  ctx.save();
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);

  // ---- Top Header: Cover + Book identity (left) + Bangumi-style score badge (right) ----
  const coverW = 13.5 * cq;
  const coverH = coverW * 1.48;
  if (cover) {
    drawCover(ctx, cover, pad, pad, coverW, coverH, cq);
  }

  const hasRating = typeof content.review.rating === "number";
  const metaPx = 2.75 * cq;

  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = palette.fg;
  let titleY = pad + 0.6 * cq;
  ctx.font = `600 ${titleLines.fontPx}px ${BOOK_FONT}`;
  titleLines.lines.slice(0, 2).forEach((line, idx) => {
    ctx.fillText(line, idx === 0 ? infoX - hang : infoX, titleY);
    titleY += titleLines.fontPx * 1.32;
  });

  const metaParts: string[] = [];
  if (content.author?.trim()) metaParts.push(content.author.trim());
  if (options.showTags && content.readingTimeLabel?.trim()) metaParts.push(content.readingTimeLabel.trim());
  if (metaParts.length > 0) {
    ctx.fillStyle = palette.muted;
    ctx.font = `${metaPx}px ${UI_FONT}`;
    ctx.fillText(
      ellipsize(metaParts.join(" · "), Math.max(8 * cq, titleMaxW), metaPx, measureWith(ctx, `{px}px ${UI_FONT}`)),
      infoX,
      titleY + 0.8 * cq,
    );
    titleY += metaPx * 1.45 + 0.8 * cq;
  }

  if (content.review.bangumi?.subjectId) {
    const bgmPx = 2.35 * cq;
    ctx.fillStyle = palette.accent;
    ctx.font = `500 ${bgmPx}px ${UI_FONT}`;
    ctx.fillText(`Bangumi #${content.review.bangumi.subjectId}`, infoX, titleY + 0.5 * cq);
  }

  // Right-aligned score medal
  if (hasRating && content.review.rating !== undefined) {
    const rating = content.review.rating;
    const scorePx = 9.2 * cq;
    const rightX = W - pad;
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.fillStyle = palette.accent;
    ctx.font = `700 ${scorePx}px ${UI_FONT}`;
    ctx.fillText(String(rating), rightX - 4.4 * cq, pad - 0.5 * cq);

    ctx.fillStyle = palette.muted;
    ctx.font = `500 ${2.8 * cq}px ${UI_FONT}`;
    ctx.fillText("/10", rightX, pad + 4.8 * cq);

    drawRatingStarsRow(ctx, rightX, pad + scorePx + 1.4 * cq, rating, 1.35 * cq, palette);

    if (content.verdictLabel?.trim()) {
      ctx.fillStyle = palette.fg;
      ctx.font = `600 ${2.65 * cq}px ${UI_FONT}`;
      ctx.fillText(content.verdictLabel.trim(), rightX, pad + scorePx + 3.8 * cq);
    }
  }

  // Header hairline
  const ruleTopY = pad + headerH + 2.2 * cq;
  ctx.fillStyle = palette.rule;
  ctx.fillRect(pad, ruleTopY, contentW, Math.max(1, 0.22 * cq));

  // ---- Body Flow ----
  let y = ruleTopY + (compactSquare ? 2.6 * cq : 3.2 * cq);
  if (radarDims.length >= MIN_REVIEW_DIMENSIONS) {
    const radarCenterY = y + radarRadius + (compactSquare ? 4.4 * cq : 5.0 * cq);
    drawRadarChart(ctx, radarDims, W / 2, radarCenterY, radarRadius, cq, palette);
    y += radarBlockH + (compactSquare ? 1.8 * cq : 2.6 * cq);
  }

  if (commentFit) {
    ctx.fillStyle = palette.fg;
    ctx.font = `${commentFit.fontPx}px ${BOOK_FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const paraStarts = new Set(commentFit.paragraphStarts);
    commentFit.lines.forEach((line, i) => {
      if (paraStarts.has(i)) y += commentFit.fontPx * COMMENT_PARAGRAPH_GAP;
      ctx.fillText(line, pad, y + (commentFit.fontPx * COMMENT_LH) / 2);
      y += commentFit.fontPx * COMMENT_LH;
    });
    if (quoteFit || tags.length > 0) y += compactSquare ? 2.4 * cq : 3.4 * cq;
  }

  if (quoteFit) {
    const quoteH = fittedBlockSize(quoteFit, QUOTE_LH, 0);
    ctx.fillStyle = palette.accent;
    roundRect(ctx, pad, y + quoteFit.fontPx * 0.2, Math.max(3, 0.55 * cq), Math.max(quoteFit.fontPx, quoteH - quoteFit.fontPx * 0.4), 0.3 * cq);
    ctx.fill();

    ctx.fillStyle = palette.muted;
    ctx.font = `${quoteFit.fontPx}px ${BOOK_FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (const line of quoteFit.lines) {
      ctx.fillText(line, pad + 3.2 * cq, y + (quoteFit.fontPx * QUOTE_LH) / 2);
      y += quoteFit.fontPx * QUOTE_LH;
    }
    if (tags.length > 0) y += compactSquare ? 2.2 * cq : 3.0 * cq;
  }

  if (tags.length > 0) {
    const tagPx = 2.45 * cq;
    const pillPadX = 2.0 * cq;
    const pillH = 4.6 * cq;
    ctx.font = `500 ${tagPx}px ${UI_FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    let tagX = pad;
    const footerLimitY = H - pad * 0.85 - footerH - 3.6 * cq;
    const tagY = Math.min(y, footerLimitY - pillH);
    for (const tag of tags) {
      const label = `#${tag}`;
      const textW = ctx.measureText(label).width;
      const pillW = textW + pillPadX * 2;
      if (tagX + pillW > W - pad) break;
      ctx.save();
      ctx.globalAlpha = 0.14;
      ctx.fillStyle = palette.accent;
      roundRect(ctx, tagX, tagY, pillW, pillH, pillH / 2);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = palette.fg;
      ctx.fillText(label, tagX + pillPadX, tagY + pillH / 2);
      tagX += pillW + 1.5 * cq;
    }
  }

  // ---- Footer: Date stamp (left) + Brand (right) ----
  const footerBottom = H - pad * 0.85;
  const footerTop = footerBottom - footerH;
  ctx.fillStyle = palette.rule;
  ctx.fillRect(pad, footerTop - 2.4 * cq, contentW, Math.max(1, 0.22 * cq));

  if (content.dateLabel?.trim()) {
    ctx.fillStyle = palette.muted;
    ctx.font = `${2.55 * cq}px ${UI_FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(content.dateLabel.trim(), pad, footerTop + footerH / 2);
  }
  if (options.showBrand) {
    drawBrand(ctx, palette, W - pad, footerBottom, cq, makePath);
  }

  ctx.restore();
  return {
    width: W,
    height: H,
    truncated: Boolean(commentFit?.truncated || quoteFit?.truncated || quoteOmitted),
  };
}

export function drawReviewCard(
  ctx: ReviewCardContext,
  content: ReviewCardContent,
  options: ReviewCardOptions,
  assets: ShareCardAssets = {},
  makePath: (d: string) => Path2D = (d) => new Path2D(d),
): ReviewCardDrawResult {
  const plan = planReviewCard(ctx, content, options, assets);
  return drawReviewCardWithPlan(ctx, content, options, plan, makePath);
}

export function renderReviewCardToCanvas(
  canvas: HTMLCanvasElement,
  content: ReviewCardContent,
  options: ReviewCardOptions,
  assets: ShareCardAssets = {},
  makePath: (d: string) => Path2D = (d) => new Path2D(d),
): ReviewCardDrawResult | null {
  const ctx = canvas.getContext("2d") as ReviewCardContext | null;
  if (!ctx) return null;
  const plan = planReviewCard(ctx, content, options, assets);
  if (canvas.width !== plan.W) canvas.width = plan.W;
  if (canvas.height !== plan.H) canvas.height = plan.H;
  return drawReviewCardWithPlan(ctx, content, options, plan, makePath);
}
