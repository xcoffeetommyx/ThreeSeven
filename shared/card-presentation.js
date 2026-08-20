(function exposeCardcadePresentation(root, factory) {
  const presentation = factory();
  if (typeof module === 'object' && module.exports) module.exports = presentation;
  root.CardcadePresentation = presentation;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createCardcadePresentation() {
  'use strict';

  const DENSITY_RANGES = Object.freeze([
    Object.freeze({ maximum: 5, name: 'loose', visibleRatio: 0.72 }),
    Object.freeze({ maximum: 8, name: 'normal', visibleRatio: 0.58 }),
    Object.freeze({ maximum: 11, name: 'tight', visibleRatio: 0.44 }),
    Object.freeze({ maximum: 14, name: 'dense', visibleRatio: 0.34 }),
    Object.freeze({ maximum: Infinity, name: 'very-dense', visibleRatio: 0.24 })
  ]);

  function fanDensity(count) {
    const safeCount = Math.max(0, Math.floor(Number(count) || 0));
    return DENSITY_RANGES.find(range => safeCount <= range.maximum) || DENSITY_RANGES.at(-1);
  }

  function calculateFanLayout({
    count,
    containerWidth,
    cardWidth,
    cardHeight = Number(cardWidth) * 1.42,
    sidePadding = 8,
    minimumVisibleIndex = 18,
    maximumRotation = 11,
    curveRatio = 0.12,
    focusLiftRatio = 0.48,
    selectedLiftRatio = 0.28,
    focusedIndex = -1
  }) {
    const safeCount = Math.max(0, Math.floor(Number(count) || 0));
    const safeContainerWidth = positiveNumber(containerWidth, 1);
    const safeCardWidth = positiveNumber(cardWidth, 1);
    const safeCardHeight = positiveNumber(cardHeight, safeCardWidth * 1.42);
    const safePadding = clamp(Number(sidePadding) || 0, 0, safeContainerWidth / 2);
    const usableWidth = Math.max(1, safeContainerWidth - safePadding * 2);
    const density = fanDensity(safeCount);
    const focusLift = Math.round(safeCardHeight * clamp(focusLiftRatio, 0, 1));
    const selectedLift = Math.round(safeCardHeight * clamp(selectedLiftRatio, 0, 1));
    const curveDepth = Math.round(safeCardHeight * clamp(curveRatio, 0, 0.3));

    if (safeCount === 0) {
      return Object.freeze({
        count: 0,
        density: density.name,
        cardWidth: safeCardWidth,
        cardHeight: safeCardHeight,
        step: 0,
        span: 0,
        curveDepth,
        focusLift,
        selectedLift,
        rowHeight: Math.ceil(safeCardHeight + focusLift + curveDepth + 12),
        minimumVisibleIndex,
        preservesIndexWidth: true,
        cards: Object.freeze([])
      });
    }

    const desiredStep = safeCardWidth * density.visibleRatio;
    const fitStep = safeCount === 1
      ? 0
      : Math.max(1, (usableWidth - safeCardWidth) / (safeCount - 1));
    const step = safeCount === 1 ? 0 : Math.min(desiredStep, fitStep);
    const span = safeCardWidth + step * Math.max(0, safeCount - 1);
    const halfCount = Math.max(1, (safeCount - 1) / 2);
    const rotationLimit = Math.min(
      positiveNumber(maximumRotation, 11),
      4.5 + Math.min(1, Math.max(0, (safeCount - 1) / 13)) * 6.5
    );
    const safeFocusedIndex = Number.isInteger(focusedIndex) && focusedIndex >= 0 && focusedIndex < safeCount
      ? focusedIndex
      : -1;

    const cards = Array.from({ length: safeCount }, (_, index) => {
      const normalized = safeCount === 1 ? 0 : (index - (safeCount - 1) / 2) / halfCount;
      const x = (index - (safeCount - 1) / 2) * step;
      const y = Math.pow(Math.abs(normalized), 1.65) * curveDepth;
      const rotation = normalized * rotationLimit;
      let focusOffsetX = 0;

      if (index === safeFocusedIndex) {
        const baseLeft = safeContainerWidth / 2 - safeCardWidth / 2 + x;
        const centerwardBias = -normalized * Math.min(safeCardWidth * 0.18, step * 1.4);
        const boundedLeft = clamp(
          baseLeft + centerwardBias,
          safePadding,
          Math.max(safePadding, safeContainerWidth - safePadding - safeCardWidth)
        );
        focusOffsetX = boundedLeft - baseLeft;
      }

      return Object.freeze({
        index,
        normalized,
        x,
        y,
        rotation,
        zIndex: index + 1,
        focusOffsetX
      });
    });

    return Object.freeze({
      count: safeCount,
      density: density.name,
      cardWidth: safeCardWidth,
      cardHeight: safeCardHeight,
      step,
      span,
      curveDepth,
      focusLift,
      selectedLift,
      rowHeight: Math.ceil(safeCardHeight + focusLift + curveDepth + 12),
      minimumVisibleIndex,
      preservesIndexWidth: safeCount <= 1 || step >= minimumVisibleIndex,
      cards: Object.freeze(cards)
    });
  }

  function fanIndexAtX(layout, localX) {
    if (!layout || !Array.isArray(layout.cards) || !layout.cards.length) return -1;
    const pointerX = Number(localX);
    if (!Number.isFinite(pointerX)) return -1;
    return layout.cards.reduce((closest, card) => {
      const distance = Math.abs(pointerX - card.x);
      return !closest || distance < closest.distance ? { index: card.index, distance } : closest;
    }, null).index;
  }

  function positiveNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
  }

  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, Number(value) || 0));
  }

  return Object.freeze({ DENSITY_RANGES, fanDensity, calculateFanLayout, fanIndexAtX });
});
