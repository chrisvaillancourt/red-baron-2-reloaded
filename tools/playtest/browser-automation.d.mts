import type { Browser, BrowserContext, LaunchOptions, Page } from '@playwright/test';

export const FLIGHT_READY_TIMEOUT_MS: 90_000;
export function automationLaunchOptions(extraArgs?: readonly string[]): LaunchOptions;
export function withAutomationPage<T>(
  run: (session: { browser: Browser; context: BrowserContext; page: Page }) => Promise<T>,
  options?: { viewport?: { width: number; height: number } },
): Promise<T>;
export function disableGamepads(context: BrowserContext): Promise<void>;
export function waitForFlightReady(page: Page, minFrames?: number): Promise<void>;
export function waitForDefenseReady(page: Page): Promise<void>;
export function waitFrames(page: Page, frames?: number, ms?: number): Promise<void>;
export const GAME_TIME_TIMEOUT_MS: number;
export function waitFlightClock(page: Page, time: number): Promise<void>;
export function waitFlightTime(page: Page, seconds: number): Promise<void>;
export function waitDefenseTime(page: Page, seconds: number): Promise<void>;
export function waitAnimations(page: Page): Promise<void>;
