import fs from 'node:fs';
import path from 'node:path';

import { expect, test, type Request } from '@playwright/test';

import {
  DEMO_PASSWORD,
  DEMO_USERS,
  dragTaskToColumn,
  login,
  MOVE_URL_RE,
  openProjectBoard,
  PROJECT_TITLES,
  seedDemoData,
} from './helpers';

interface Sc003Metrics {
  taskCount: number;
  boardLoadMs: number;
  thresholdMs: number;
  passed: boolean;
}

interface Sc002Metrics {
  samples: number;
  durationsMs: number[];
  minMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  thresholdMs: number;
  passed: boolean;
}

interface PerformanceSummary {
  measuredAt: string;
  sc003?: Sc003Metrics;
  sc002?: Sc002Metrics;
}

function roundMs(value: number): number {
  return Number(value.toFixed(1));
}

function computeStats(samples: readonly number[]): {
  minMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
} {
  const sorted = [...samples].sort((a, b) => a - b);
  const count = sorted.length;
  const minMs = sorted[0] ?? 0;
  const maxMs = sorted[count - 1] ?? 0;
  const mid = Math.floor(count / 2);
  const medianMs =
    count % 2 === 0 ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2 : (sorted[mid] ?? 0);
  const p95Index = Math.max(0, Math.ceil(0.95 * count) - 1);
  const p95Ms = sorted[p95Index] ?? maxMs;

  return {
    minMs: roundMs(minMs),
    medianMs: roundMs(medianMs),
    p95Ms: roundMs(p95Ms),
    maxMs: roundMs(maxMs),
  };
}

const summary: PerformanceSummary = {
  measuredAt: new Date().toISOString(),
};

test.describe.serial('Performance benchmarks (T100)', () => {
  test.beforeAll(() => {
    seedDemoData();
  });

  test.afterAll(() => {
    summary.measuredAt = new Date().toISOString();
    const payload = JSON.stringify(summary, null, 2);
    console.log(`PERF_SUMMARY_JSON=${JSON.stringify(summary)}`);

    const outputPath = process.env.PERF_OUTPUT_PATH;
    if (outputPath) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, `${payload}\n`, 'utf8');
    }
  });

  test('SC-003: board with 200 tasks loads under 2 s', async ({ page }) => {
    await login(page, DEMO_USERS.anya, DEMO_PASSWORD);

    const bigProjectLink = page
      .locator('a[href^="/projects/"][href$="/board"]')
      .filter({ hasText: PROJECT_TITLES.big })
      .first();
    await expect(bigProjectLink).toBeVisible();

    const bigBoardUrl = await bigProjectLink.getAttribute('href');
    expect(bigBoardUrl).toBeTruthy();
    if (!bigBoardUrl) {
      throw new Error('Could not resolve URL for 200-task benchmark project');
    }

    const start = performance.now();
    await page.goto(bigBoardUrl);
    await expect(page.locator('[data-testid^="task-card-"]')).toHaveCount(200);
    const boardLoadMs = roundMs(performance.now() - start);

    summary.sc003 = {
      taskCount: 200,
      boardLoadMs,
      thresholdMs: 2000,
      passed: boardLoadMs < 2000,
    };

    console.log(`[SC-003] 200-task board load: ${boardLoadMs} ms (threshold < 2000 ms)`);
    expect(boardLoadMs).toBeLessThan(2000);
  });

  test('SC-002: 20 consecutive /move requests have p95 < 1 s', async ({ page }) => {
    test.setTimeout(90_000);

    await login(page, DEMO_USERS.anya, DEMO_PASSWORD);
    await openProjectBoard(page, PROJECT_TITLES.clip);

    const initialCard = page
      .getByTestId('kanban-column-PREPRODUCTION')
      .locator('[data-testid^="task-card-"]')
      .filter({ hasText: 'Найти локацию для съёмки' })
      .first();
    await expect(initialCard).toBeVisible();

    const taskTestId = await initialCard.getAttribute('data-testid');
    expect(taskTestId).toBeTruthy();
    if (!taskTestId) {
      throw new Error('Missing data-testid on task card for SC-002 benchmark');
    }

    const requestStarts = new Map<Request, number>();
    const onRequest = (request: Request): void => {
      if (request.method() === 'POST' && MOVE_URL_RE.test(request.url())) {
        requestStarts.set(request, performance.now());
      }
    };
    page.on('request', onRequest);

    const durationsMs: number[] = [];

    try {
      for (let i = 0; i < 20; i += 1) {
        const sourceStage = i % 2 === 0 ? 'PREPRODUCTION' : 'SHOOTING';
        const targetStage = i % 2 === 0 ? 'SHOOTING' : 'PREPRODUCTION';

        const card = page.getByTestId(`kanban-column-${sourceStage}`).getByTestId(taskTestId);
        const moveResponsePromise = page.waitForResponse(
          (response) => response.request().method() === 'POST' && MOVE_URL_RE.test(response.url()),
        );

        await dragTaskToColumn(page, card, `kanban-column-${targetStage}`);

        const moveResponse = await moveResponsePromise;
        expect(moveResponse.status()).toBe(200);
        await moveResponse.finished();

        const finishedAt = performance.now();
        const request = moveResponse.request();
        const timing = request.timing();
        const fallbackStart = requestStarts.get(request);
        const rawDuration =
          timing.responseEnd > 0
            ? timing.responseEnd
            : fallbackStart !== undefined
              ? finishedAt - fallbackStart
              : 0;

        durationsMs.push(roundMs(rawDuration));
        requestStarts.delete(request);

        await expect(
          page.getByTestId(`kanban-column-${targetStage}`).getByTestId(taskTestId),
        ).toBeVisible();
        await page.waitForTimeout(50);
      }
    } finally {
      page.off('request', onRequest);
    }

    const stats = computeStats(durationsMs);
    summary.sc002 = {
      samples: durationsMs.length,
      durationsMs,
      ...stats,
      thresholdMs: 1000,
      passed: stats.p95Ms < 1000,
    };

    console.log(
      `[SC-002] 20 /move requests: min=${stats.minMs}ms median=${stats.medianMs}ms p95=${stats.p95Ms}ms max=${stats.maxMs}ms (threshold p95 < 1000ms)`,
    );
    expect(stats.p95Ms).toBeLessThan(1000);
  });
});
