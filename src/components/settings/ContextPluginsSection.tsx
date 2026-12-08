import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/button";
import { InfoBox } from "../ui/InfoBox";
import { SettingsPanel, SettingsPanelRow } from "../ui/SettingsSection";
import { Toggle } from "../ui/toggle";
import { FolderOpen, RefreshCw } from "../icons";
import { useSettingsStore } from "../../stores/settingsStore";
import type { ContextPluginEntry } from "../../types/contextPlugins";

interface PluginRowProps {
  entry: ContextPluginEntry;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
}

function PluginRow({ entry, enabled, onToggle }: PluginRowProps) {
  const { t } = useTranslation();
  const plugin = entry.plugin;
  const failedRun = entry.lastOutcome && entry.lastOutcome !== "ok" ? entry.lastOutcome : null;

  return (
    <SettingsPanel data-testid="context-plugin">
      <SettingsPanelRow className="flex items-start gap-3">
        <Toggle
          checked={!!plugin && enabled}
          disabled={!plugin}
          onChange={onToggle}
          ariaLabel={t("toneStyle.contextPlugins.enabled", { plugin: plugin?.name ?? entry.id })}
        />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="truncate text-[13px] text-foreground">{plugin?.name ?? entry.id}</p>
          {plugin?.description && (
            <p className="text-[12px] text-muted-foreground">{plugin.description}</p>
          )}
          {plugin && (
            <>
              <p className="text-[12px] text-muted-foreground">
                {t("toneStyle.contextPlugins.apps", { apps: plugin.match.join(", ") })}
              </p>
              <p className="text-[12px] text-muted-foreground" dir="ltr">
                {t("toneStyle.contextPlugins.command")}{" "}
                <code className="break-all font-mono">{plugin.command.join(" ")}</code>
              </p>
              {plugin.permissions.includes("windowTitle") && (
                <p className="text-[12px] text-muted-foreground">
                  {t("toneStyle.contextPlugins.windowTitlePermission")}
                </p>
              )}
            </>
          )}
          {entry.error && (
            <p className="text-[12px] text-destructive">
              {t("toneStyle.contextPlugins.invalid", { code: entry.error.code })}
            </p>
          )}
          {failedRun && (
            <p className="text-[12px] text-warning">
              {t("toneStyle.contextPlugins.lastRunFailed", { outcome: failedRun })}
            </p>
          )}
        </div>
      </SettingsPanelRow>
    </SettingsPanel>
  );
}

/**
 * Settings → Tone & Style → Context plugins: user-installed executables that
 * add words (and an instruction) to a dictation into the apps they name. The
 * list is read from userData/context-plugins in the main process; only the
 * ids switched on are stored here. New plugins are off.
 */
export default function ContextPluginsSection() {
  const { t } = useTranslation();
  const enabledIds = useSettingsStore((s) => s.contextPlugins);
  const setContextPlugins = useSettingsStore((s) => s.setContextPlugins);
  const sendToCloud = useSettingsStore((s) => s.contextPluginsCloud);
  const setSendToCloud = useSettingsStore((s) => s.setContextPluginsCloud);
  const [entries, setEntries] = useState<ContextPluginEntry[] | null>(null);
  const [root, setRoot] = useState("");

  const reload = useCallback(async () => {
    const result = await window.electronAPI?.listContextPlugins?.().catch(() => null);
    setEntries(result?.plugins ?? []);
    setRoot(result?.root ?? "");
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const toggle = (id: string, enabled: boolean) => {
    const others = useSettingsStore.getState().contextPlugins.filter((entry) => entry !== id);
    setContextPlugins(enabled ? [...others, id] : others);
  };

  return (
    <section className="mt-8" aria-labelledby="context-plugins-title">
      <div className="mb-4">
        <h4
          id="context-plugins-title"
          className="text-[15px] font-normal! tracking-normal! text-foreground"
        >
          {t("toneStyle.contextPlugins.title")}
        </h4>
        <p className="mt-1 text-[13px] text-muted-foreground">
          {t("toneStyle.contextPlugins.description")}
        </p>
      </div>

      <SettingsPanel className="mb-3">
        <SettingsPanelRow className="flex items-center gap-3">
          <Toggle
            checked={sendToCloud}
            onChange={setSendToCloud}
            ariaLabel={t("toneStyle.contextPlugins.cloud")}
          />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] text-foreground">{t("toneStyle.contextPlugins.cloud")}</p>
            <p className="text-[12px] text-muted-foreground">
              {t("toneStyle.contextPlugins.cloudHint")}
            </p>
          </div>
        </SettingsPanelRow>
      </SettingsPanel>

      {entries !== null && entries.length === 0 && (
        <InfoBox className="mb-3 p-3">
          <p className="text-[13px] text-foreground" dir="auto">
            {t("toneStyle.contextPlugins.empty", { folder: root })}
          </p>
        </InfoBox>
      )}

      <div className="space-y-3">
        {(entries ?? []).map((entry) => (
          <PluginRow
            key={entry.id}
            entry={entry}
            enabled={enabledIds.includes(entry.id)}
            onToggle={(enabled) => toggle(entry.id, enabled)}
          />
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => void window.electronAPI?.revealContextPlugins?.()}
        >
          <FolderOpen className="size-4" />
          {t("toneStyle.contextPlugins.openFolder")}
        </Button>
        <Button variant="outline" size="sm" onClick={() => void reload()}>
          <RefreshCw className="size-4" />
          {t("toneStyle.contextPlugins.reload")}
        </Button>
      </div>
    </section>
  );
}
