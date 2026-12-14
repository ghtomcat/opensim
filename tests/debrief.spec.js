/**
 * The end screens belong to the flight (index.html clearEndScreens(), on the session's stop): Back from a crash and the
 * same mission again starts clean — no "CRASH — …" over the new flight (found 2026-12-14 by Markus: the 777 veered off
 * at Changi, Back, Changi again, and the old runway-excursion debrief came straight up); a crash in the new flight opens
 * its own; Back inside the debrief's 1.5 s delay doesn't open it over the next flight.
 *
 * Run:  npx playwright test tests/debrief.spec.js
 */
import { test, expect } from '@playwright/test';

const MISSION = 'singapore-london';

async function load(page) {
  await page.goto(`/?mission=${MISSION}&test=1`);
  await page.waitForFunction(() => window.simReady === true);
}

/* Full thrust, full right steering above 70 kt: off the side of 20C — a runway-excursion crash */
const veerOff = (page) => page.evaluate(() => {
  window.simSetState({ paused: false, lever: 1, athr: false, parkBrake: false });
  for (let i = 0; i < 60 * 60 && !window.simGetState().crashed; i++) {
    if (window.simGetState().gs > 70) window.simSetState({ steer: 1 });
    window.simStep(1);
  }
  return window.simGetState().crashReason;
});

const screen = (page) => page.evaluate(() => ({
  debrief: document.getElementById('debrief').classList.contains('visible'),
  title:   document.querySelector('#debrief .debrief-title').textContent,
  crashed: window.simGetState().crashed,
}));

test('Back from a crash, the same mission again: no crash screen; a new crash opens its own', async ({ page }) => {
  await load(page);
  expect(await veerOff(page)).toMatch(/^RUNWAY EXCURSION/);
  await page.waitForTimeout(2000);                                   // the debrief opens 1.5 s after the crash
  expect((await screen(page)).debrief).toBe(true);

  await page.goBack();
  await page.evaluate((id) => window.simLoad(id), MISSION);
  await page.waitForTimeout(500);
  expect(await screen(page)).toMatchObject({ debrief: false, crashed: false });

  expect(await veerOff(page)).toMatch(/^RUNWAY EXCURSION/);         // the triggers re-armed
  await page.waitForTimeout(2000);
  expect(await screen(page)).toMatchObject({ debrief: true, crashed: true });
});

test('Back inside the debrief\'s delay: it doesn\'t open over the next flight', async ({ page }) => {
  await load(page);
  expect(await veerOff(page)).toMatch(/^RUNWAY EXCURSION/);
  await page.waitForTimeout(300);                                    // the renderer has seen the crash; the debrief waits
  await page.goBack();
  await page.evaluate((id) => window.simLoad(id), MISSION);
  await page.waitForTimeout(2000);                                   // past the old 1.5 s
  expect(await screen(page)).toMatchObject({ debrief: false, crashed: false });
});
