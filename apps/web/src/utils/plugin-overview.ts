export interface PluginListItem {
  id: string;
  name: string;
  package_name?: string;
  display_name?: string | null;
  instance_note?: string | null;
  enabled: boolean;
  version: number;
  revision?: string;
  package_version: string;
  outdated?: boolean;
  metadata: { description?: string; skills: number; servers: number };
  source: {
    type?: string;
    url?: string;
    ref?: string;
    directory?: string;
    sha?: string;
  };
  pending_review?: string[];
  summary?: {
    toolsEnabled: number;
    toolsApproved: number;
    skillsEnabled: number;
    skillsTotal: number;
    servers: number;
    activeWorkflows: number;
    autoSyncTools: boolean;
    lastCheckAt: string | null;
    lastSyncStatus: "unchanged" | "updated" | "review" | "failed" | null;
  };
}

export interface PluginPackageSummary {
  packageName: string;
  activeHash: string;
  activeVersion: string;
  source: {
    type?: string;
    url?: string;
    ref?: string;
    directory?: string;
    sha?: string;
  };
  metadata: { description?: string; skills?: number; servers?: number };
  version: number;
  versionCount: number;
  createdAt: string;
  updatedAt: string;
  instances: PluginListItem[];
}

export function pluginDisplayTitle(plugin: {
  name: string;
  display_name?: string | null;
  displayName?: string | null;
}): string {
  const display = (plugin.display_name ?? plugin.displayName ?? "").trim();
  return display || plugin.name;
}
