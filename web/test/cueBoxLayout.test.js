import { describe, it, expect } from 'vitest';
import { pictureBox, cueBoxFromLayout } from '../lib/player/useCueOverlay';
import { fitBox, NO_BARS } from '../lib/player/autoFit';
import { cueFontPx } from '../lib/player/cueStyle';

/**
 * Review 2, bug 1. With no crop from useAutoFit (shouldSample false: a 16:9
 * frame on a 16:9 stage), the caption box must be exactly what HEAD 8cc6f46
 * gave: pictureBox with fit 'width' and the inset from detectBakedBars.
 * Using layout.visible alone made the box the whole frame, so captions fell
 * into the baked bar and the text grew from 21.4 to 28.7px.
 */
const stage = { left: 0, top: 0, width: 1920, height: 1080 };
const inset = (1 - (1920 / 2.39) / 1080) / 2;   // baked 2.39:1 letterbox, ~0.128

describe('caption box with an autoFit layout', () => {
  it('matches HEAD on a 16:9 screen when autoFit has no crop', () => {
    const layout = { bars: NO_BARS, ...fitBox({ mode: 'contain', stageW: 1920, stageH: 1080, videoW: 1920, videoH: 1080 }) };
    const head = pictureBox({ videoW: 1920, videoH: 1080, rect: stage, host: stage, fit: 'width', inset });
    const now = cueBoxFromLayout(layout, inset);
    expect(now.left).toBeCloseTo(head.left, 6);
    expect(now.top).toBeCloseTo(head.top, 6);
    expect(now.width).toBeCloseTo(head.width, 6);
    expect(now.height).toBeCloseTo(head.height, 6);
    expect(cueFontPx(now.height, { phone: false })).toBeCloseTo(cueFontPx(head.height, { phone: false }), 6);
  });

  it('matches HEAD with no baked bars', () => {
    const layout = { bars: NO_BARS, ...fitBox({ mode: 'contain', stageW: 1920, stageH: 1080, videoW: 1920, videoH: 1080 }) };
    const head = pictureBox({ videoW: 1920, videoH: 1080, rect: stage, host: stage, fit: 'width', inset: 0 });
    expect(cueBoxFromLayout(layout, 0)).toEqual(head);
  });

  it('uses the cropped picture as is once autoFit is sure of the bars', () => {
    const bars = { top: 8 / 64, bottom: 8 / 64, left: 0, right: 0 };
    const layout = { bars, ...fitBox({ mode: 'contain', stageW: 1921, stageH: 967, videoW: 1280, videoH: 720, bars }) };
    const v = layout.visible;
    expect(cueBoxFromLayout(layout, inset)).toEqual({ left: v.x, top: v.y, width: v.w, height: v.h });
  });
});
