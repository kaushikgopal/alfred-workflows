import assert from "node:assert/strict";
import { it } from "node:test";
import { buildMatchKeys, buildUninstallPlan, matchEntryName } from "../workflow/lib/matcher.ts";
import type { AppBundle, ArtifactCategory, DiscoveredArtifact } from "../workflow/lib/model.ts";

it("keeps shared app group matches out of the default uninstall plan", () => {
  const app: AppBundle = {
    path: "/Applications/Example.app" as AppBundle["path"],
    name: "Example", bundleName: null, executableName: null,
    bundleId: "com.example.app", version: null, embeddedBundleIds: [],
    appGroups: ["TEAM123456.com.example.shared"], sizeBytes: 1, isRunning: false,
    homebrewCask: null, protection: { kind: "none" },
  };
  const keys = buildMatchKeys(app);
  const artifact = (name: string, category: ArtifactCategory): DiscoveredArtifact => {
    const hit = matchEntryName(name, category, keys);
    assert.ok(hit);
    return { path: `/Library/${category}/${name}`, category, sizeBytes: 1, matchReason: hit.reason, requiresAdmin: false };
  };
  const exact = artifact("TEAM123456.com.example.shared", "group_containers");
  const prefix = artifact("TEAM123456.com.example.shared.helper", "group_containers");
  const preference = artifact("TEAM123456.com.example.shared.plist", "preferences");
  const bundleGroup = artifact("com.example.app", "group_containers");
  const cache = artifact("com.example.app", "caches");
  const plan = buildUninstallPlan(app, [exact, prefix, preference, bundleGroup, cache], {
    includeLeftovers: true, quitIfRunning: false, unlinkHomebrewCask: false,
  });
  assert.deepEqual(plan.artifacts.map(({ path }) => path), [app.path, cache.path]);
  assert.deepEqual(plan.warnings, ["Shared app group data was kept because other apps may use it."]);
});
