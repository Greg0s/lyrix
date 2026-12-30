// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANDROID_STORAGE_KEY, detectAndroidApp, isAndroidApp, resetAndroidApp } from "../../src/androidApp";

/** What tells the Play Store's app from the site, which shows more (src/androidApp.ts). */

function openedFrom(referrer: string, address = "/"): void {
  window.history.replaceState(null, "", address);
  vi.spyOn(document, "referrer", "get").mockReturnValue(referrer);
  detectAndroidApp();
}

beforeEach(() => {
  resetAndroidApp();
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe("the Android app", () => {
  it("is known by its own package's referrer, not another app's nor the site's", () => {
    for (const other of ["", "https://www.google.com/", "android-app://com.google.android.gm/", "android-app://app.mintymoon.lyrix.fake/"]) {
      openedFrom(other);
      expect(isAndroidApp(), other).toBe(false);
    }
    openedFrom("android-app://app.mintymoon.lyrix/");
    expect(isAndroidApp()).toBe(true);
  });

  it("is known by the mark on its address, which goes, the rest of the address kept", () => {
    openedFrom("", "/salon/ABC234?utm_source=x&app=android#top");
    expect(isAndroidApp()).toBe(true);
    expect(`${location.pathname}${location.search}${location.hash}`).toBe("/salon/ABC234?utm_source=x#top");
  });

  it("is still known after a reload that says nothing of it, for the tab alone: Chrome shares its localStorage", () => {
    openedFrom("", "/?app=android");
    resetAndroidApp();
    openedFrom("");
    expect(isAndroidApp()).toBe(true);
    expect(window.sessionStorage.getItem(ANDROID_STORAGE_KEY)).toBe("1");
    expect(window.localStorage.length).toBe(0);
  });

  it("stores nothing on the site", () => {
    openedFrom("https://www.google.com/");
    expect(window.sessionStorage.length).toBe(0);
  });
});
