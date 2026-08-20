import assert from 'node:assert/strict';
import test from 'node:test';
import presentation from '../shared/card-presentation.js';

const { calculateFanLayout, fanDensity, fanIndexAtX } = presentation;
const STRESS_COUNTS = [5, 7, 10, 13, 15, 20];

test('maps hand sizes onto the intended adaptive density bands', () => {
  assert.equal(fanDensity(5).name, 'loose');
  assert.equal(fanDensity(7).name, 'normal');
  assert.equal(fanDensity(10).name, 'tight');
  assert.equal(fanDensity(13).name, 'dense');
  assert.equal(fanDensity(20).name, 'very-dense');
});

test('lays out stress-test hands inside a narrow portrait viewport without shrinking cards', () => {
  for (const count of STRESS_COUNTS) {
    const layout = calculateFanLayout({
      count,
      containerWidth: 360,
      cardWidth: 94,
      cardHeight: 134,
      sidePadding: 8
    });

    assert.equal(layout.cards.length, count);
    assert.equal(layout.cardWidth, 94);
    assert.ok(layout.span <= 344.0001, `${count} cards should fit the usable viewport width`);
    assert.ok(layout.step > 0);
    assert.ok(layout.rowHeight > layout.cardHeight);
  }
});

test('produces a shallow symmetric curve and outward rotations', () => {
  const layout = calculateFanLayout({ count: 13, containerWidth: 360, cardWidth: 94, cardHeight: 134 });
  const first = layout.cards[0];
  const center = layout.cards[6];
  const last = layout.cards.at(-1);

  assert.ok(first.rotation < 0);
  assert.equal(center.rotation, 0);
  assert.ok(last.rotation > 0);
  assert.ok(Math.abs(first.rotation + last.rotation) < 0.0001);
  assert.ok(Math.abs(first.x + last.x) < 0.0001);
  assert.ok(Math.abs(first.y - last.y) < 0.0001);
  assert.ok(first.y > center.y);
  assert.ok(Math.abs(first.rotation) <= 11);
});

test('moves an edge-focused card inward far enough to expose its complete face', () => {
  const layout = calculateFanLayout({
    count: 20,
    containerWidth: 320,
    cardWidth: 88,
    cardHeight: 125,
    sidePadding: 8,
    focusedIndex: 0
  });
  const focused = layout.cards[0];
  const focusedLeft = 160 - 44 + focused.x + focused.focusOffsetX;

  assert.ok(focused.focusOffsetX > 0);
  assert.ok(focusedLeft >= 8);
});

test('reports when density necessarily compresses below the desired corner-index width', () => {
  const readable = calculateFanLayout({ count: 13, containerWidth: 390, cardWidth: 94, minimumVisibleIndex: 18 });
  const compressed = calculateFanLayout({ count: 20, containerWidth: 320, cardWidth: 88, minimumVisibleIndex: 18 });

  assert.equal(readable.preservesIndexWidth, true);
  assert.equal(compressed.preservesIndexWidth, false);
});

test('maps overlapping pointer positions back to the intended card anchor', () => {
  for (const count of STRESS_COUNTS) {
    const layout = calculateFanLayout({ count, containerWidth: 360, cardWidth: 94, cardHeight: 134 });
    for (const card of layout.cards) {
      assert.equal(fanIndexAtX(layout, card.x), card.index, `${count}-card hand should target card ${card.index}`);
    }
  }
});
