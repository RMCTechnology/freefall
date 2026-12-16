/**
 * Development seed (`FREEFALL_DEV_SEED=true`, refused in production): one
 * workspace with mock models in the deployment's region, a default policy
 * and an owner seat for `dev.owner` tokens. Lets the macOS client, the admin
 * console and the eval harness run against a local gateway without keys.
 */
import { Policy, type Workspace } from "@freefall/protocol";
import type { GatewayServices } from "./services.ts";

/** User id of the seeded owner (`dev.owner` token). */
export const DEV_OWNER_USER_ID = "owner";

/** Create the dev workspace if it does not exist yet. Idempotent. */
export async function seedDevWorkspace(services: GatewayServices): Promise<Workspace> {
  const { config, workspaces, clock } = services;
  const existing = await workspaces.getWorkspace(config.devWorkspaceId);
  if (existing !== undefined) return existing;
  const now = clock.now();
  const workspace: Workspace = {
    id: config.devWorkspaceId,
    name: "Freefall development workspace",
    plan: "business",
    region: config.region,
    defaultLocale: "auto",
    createdAt: now,
    updatedAt: now,
    modelConfig: {
      planner: { provider: "mock", model: "mock-planner", hosting: "cloud" },
      guard: { provider: "mock", model: "mock-guard", hosting: "cloud" },
      voice: { provider: "mock", model: "mock-voice", hosting: "cloud" },
    },
  };
  await workspaces.putWorkspace(workspace);
  await workspaces.putPolicy(Policy.parse({ workspaceId: workspace.id, appBlocklist: ["com.1password.1password", "com.apple.keychainaccess"], updatedAt: now }));
  await workspaces.putSeat({
    id: "seat_dev_owner",
    workspaceId: workspace.id,
    userId: DEV_OWNER_USER_ID,
    email: "owner@dev.freefall.invalid",
    displayName: "Dev Owner",
    role: "owner",
    status: "active",
    createdAt: now,
  });
  services.logger.info("dev.seeded", { workspaceId: workspace.id });
  return workspace;
}
