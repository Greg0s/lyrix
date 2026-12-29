import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ANDROID_PACKAGE, ANDROID_PARAM, ANDROID_PARAM_VALUE } from "../../../src/androidApp";
import { cssColorToHex } from "../../../scripts/lib/favicon";

/**
 * The Play Store's package (android/): a Trusted Web Activity, an Android app
 * that opens https://lyrix.mintymoon.app/ in Chrome, full screen. Bubblewrap
 * generated it from android/twa-manifest.json, which app/build.gradle repeats;
 * nothing rebuilds one from the other, so these checks keep them, the web
 * manifest and the site's Digital Asset Links in step. An app whose
 * assetlinks.json doesn't name it opens with Chrome's address bar on top.
 */

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

interface TwaManifest {
  packageId: string;
  host: string;
  startUrl: string;
  name: string;
  launcherName: string;
  themeColor: string;
  themeColorDark: string;
  navigationColor: string;
  navigationColorDark: string;
  backgroundColor: string;
  appVersionName: string;
  appVersionCode: number;
  webManifestUrl: string;
  signingKey: { path: string; alias: string };
}

const twa = JSON.parse(read("android/twa-manifest.json")) as TwaManifest;
const gradle = read("android/app/build.gradle");
const web = JSON.parse(read("public/manifest.webmanifest")) as { name: string; start_url: string; theme_color: string };
const tokens = read("src/styles/tokens.css");
const html = read("index.html");

/** A custom property's value in a block of CSS. */
function cssVar(css: string, name: string): string {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(css);
  if (!match) throw new Error(`${name} not found`);
  return match[1].trim();
}

/** The value build.gradle's twaManifest map gives a key. */
function gradleValue(key: string): string {
  const match = new RegExp(`\\b${key}: '([^']*)'`).exec(gradle);
  if (!match) throw new Error(`${key} not found in app/build.gradle`);
  return match[1];
}

describe("the Android app", () => {
  it("opens the production site, at the web manifest's start", () => {
    const canonical = /<link rel="canonical" href="https:\/\/([^/]+)\/"/.exec(html)?.[1];
    expect(twa.host).toBe(canonical);
    expect(twa.startUrl).toBe(web.start_url);
    expect(twa.webManifestUrl).toBe(`https://${twa.host}/manifest.webmanifest`);
    expect(gradleValue("hostName")).toBe(twa.host);
    expect(gradleValue("launchUrl")).toBe(twa.startUrl);
  });

  it("is named after the site, its package after the domain", () => {
    expect(twa.name).toBe(web.name);
    expect(gradleValue("name")).toBe(twa.name);
    expect(gradleValue("launcherName")).toBe(twa.launcherName);
    expect(twa.packageId).toBe(twa.host.split(".").reverse().join("."));
    expect(gradle).toContain(`applicationId "${twa.packageId}"`);
  });

  it("tells the site it is the app, as the site reads it (src/androidApp.ts)", () => {
    expect(ANDROID_PACKAGE).toBe(twa.packageId);
    const launcher = read("android/app/src/main/java/app/mintymoon/lyrix/LauncherActivity.java");
    expect(launcher).toContain(`appendQueryParameter("${ANDROID_PARAM}", "${ANDROID_PARAM_VALUE}")`);
  });

  it("colours its bars and splash screen with the page's background, light and dark", () => {
    const dark = /:root\[data-theme="dark"\]\s*\{[^}]*\}/.exec(tokens)?.[0] ?? "";
    const light = cssColorToHex(cssVar(tokens, "--color-page-bg")).toUpperCase();
    const darkBg = cssColorToHex(cssVar(dark, "--color-page-bg")).toUpperCase();
    expect(light).toBe(web.theme_color.toUpperCase());
    for (const key of ["themeColor", "navigationColor", "backgroundColor"] as const) {
      expect(twa[key]).toBe(light);
      expect(gradleValue(key)).toBe(light);
    }
    for (const key of ["themeColorDark", "navigationColorDark"] as const) {
      expect(twa[key]).toBe(darkBg);
      expect(gradleValue(key)).toBe(darkBg);
    }
  });

  it("has one version, in both files (Play refuses a version code it has seen)", () => {
    expect(gradle).toContain(`versionCode ${twa.appVersionCode}`);
    expect(gradle).toContain(`versionName "${twa.appVersionName}"`);
  });

  it("targets the API level Google Play requires of new apps", () => {
    expect(Number(/targetSdkVersion (\d+)/.exec(gradle)?.[1])).toBeGreaterThanOrEqual(36);
  });

  it("never has a signing key in the repository", () => {
    const files = execFileSync("git", ["ls-files", "android"], { cwd: root, encoding: "utf8" }).split(/\r?\n/);
    expect(files.filter((file) => /\.(jks|keystore|p12|pem)$|key\.properties$/.test(file))).toEqual([]);
  });

  it("is named by the site's Digital Asset Links, once they exist", () => {
    const path = "public/.well-known/assetlinks.json";
    if (!existsSync(new URL(path, root))) return;
    const statements = JSON.parse(read(path)) as {
      relation: string[];
      target: { namespace: string; package_name: string; sha256_cert_fingerprints: string[] };
    }[];
    const app = statements.find((statement) => statement.target.package_name === twa.packageId);
    expect(app?.relation).toContain("delegate_permission/common.handle_all_urls");
    expect(app?.target.namespace).toBe("android_app");
    expect(app?.target.sha256_cert_fingerprints.length).toBeGreaterThan(0);
    for (const fingerprint of app?.target.sha256_cert_fingerprints ?? []) {
      expect(fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    }
  });
});
