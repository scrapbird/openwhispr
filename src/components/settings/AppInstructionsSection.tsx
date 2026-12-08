import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/button";
import { InfoBox } from "../ui/InfoBox";
import { INPUT_CLASS, Input } from "../ui/input";
import { SettingsPanel, SettingsPanelRow } from "../ui/SettingsSection";
import { Toggle } from "../ui/toggle";
import { ChevronDown, ChevronUp, Plus, Trash2 } from "../icons";
import { cn } from "../lib/utils";
import { selectIsCloudCleanupMode, useSettingsStore } from "../../stores/settingsStore";
import { APP_INSTRUCTION_LIMITS } from "../../utils/appInstructions.js";
import type { AppInstructionRule } from "../../config/prompts/appInstructions";

const newRuleId = () =>
  globalThis.crypto?.randomUUID?.() ?? `rule-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const joinTerms = (match: string[]) => match.join(", ");

function updateRules(update: (rules: AppInstructionRule[]) => AppInstructionRule[]) {
  const store = useSettingsStore.getState();
  store.setAppInstructions(update(store.appInstructions));
}

interface RuleEditorProps {
  rule: AppInstructionRule;
  index: number;
  count: number;
}

// The fields keep their own text, so typing a comma or a trailing space isn't
// normalized away under the caret; every change is saved as it is typed.
function RuleEditor({ rule, index, count }: RuleEditorProps) {
  const { t } = useTranslation();
  const [matchText, setMatchText] = useState(() => joinTerms(rule.match));
  const [instruction, setInstruction] = useState(rule.instruction);
  const patch = (changes: Partial<AppInstructionRule>) =>
    updateRules((rules) =>
      rules.map((entry) => (entry.id === rule.id ? { ...entry, ...changes } : entry))
    );
  const move = (offset: number) =>
    updateRules((rules) => {
      const next = [...rules];
      const [moved] = next.splice(index, 1);
      next.splice(index + offset, 0, moved);
      return next;
    });
  const title = rule.label || joinTerms(rule.match) || t("toneStyle.appInstructions.untitled");
  const matchId = `app-instruction-match-${rule.id}`;
  const instructionId = `app-instruction-text-${rule.id}`;

  return (
    <SettingsPanel data-testid="app-instruction-rule">
      <SettingsPanelRow className="flex items-center gap-3">
        <Toggle
          checked={rule.enabled}
          onChange={(enabled) => patch({ enabled })}
          ariaLabel={t("toneStyle.appInstructions.enabled", { app: title })}
        />
        <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{title}</span>
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          disabled={index === 0}
          onClick={() => move(-1)}
          title={t("toneStyle.appInstructions.moveUp")}
          aria-label={t("toneStyle.appInstructions.moveUp")}
        >
          <ChevronUp className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          disabled={index === count - 1}
          onClick={() => move(1)}
          title={t("toneStyle.appInstructions.moveDown")}
          aria-label={t("toneStyle.appInstructions.moveDown")}
        >
          <ChevronDown className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          onClick={() => updateRules((rules) => rules.filter((entry) => entry.id !== rule.id))}
          title={t("toneStyle.appInstructions.delete")}
          aria-label={t("toneStyle.appInstructions.delete")}
        >
          <Trash2 className="size-4" />
        </Button>
      </SettingsPanelRow>
      <SettingsPanelRow className="space-y-3">
        <div>
          <label htmlFor={matchId} className="mb-1 block text-[12px] text-muted-foreground">
            {t("toneStyle.appInstructions.appLabel")}
          </label>
          <Input
            id={matchId}
            dir="auto"
            value={matchText}
            placeholder={t("toneStyle.appInstructions.appPlaceholder")}
            onChange={(event) => {
              setMatchText(event.target.value);
              patch({ match: event.target.value.split(",") });
            }}
            className="h-8 text-[13px]"
          />
          <p className="mt-1 text-[12px] text-muted-foreground">
            {t("toneStyle.appInstructions.appHint")}
          </p>
        </div>
        <div>
          <label htmlFor={instructionId} className="mb-1 block text-[12px] text-muted-foreground">
            {t("toneStyle.appInstructions.instructionLabel")}
          </label>
          <textarea
            id={instructionId}
            dir="auto"
            value={instruction}
            maxLength={APP_INSTRUCTION_LIMITS.instructionLength}
            placeholder={t("toneStyle.appInstructions.instructionPlaceholder")}
            onChange={(event) => {
              setInstruction(event.target.value);
              patch({ instruction: event.target.value });
            }}
            rows={3}
            className={cn(INPUT_CLASS, "h-auto min-h-[72px] resize-y text-[13px]")}
          />
        </div>
      </SettingsPanelRow>
    </SettingsPanel>
  );
}

/**
 * Settings → Tone & Style → App instructions: the user's own cleanup
 * instructions per app, matched against the app being dictated into (first
 * match wins). Independent of the Tones & voices switch, and applied after a
 * custom cleanup prompt too; BYOK and local cleanup only.
 */
export default function AppInstructionsSection() {
  const { t } = useTranslation();
  const rules = useSettingsStore((s) => s.appInstructions);
  const useCleanupModel = useSettingsStore((s) => s.useCleanupModel);
  const cloudCleanup = useSettingsStore(selectIsCloudCleanupMode);
  const [lastApp, setLastApp] = useState<{ label: string; match: string[] } | null>(null);

  // The app last dictated into, for a one-click rule: users needn't know that
  // VS Code reports itself as "Code" or a terminal by its bundle id.
  useEffect(() => {
    let cancelled = false;
    void window.electronAPI
      ?.getLastDictationApp?.()
      ?.then((app) => {
        if (!cancelled) setLastApp(app ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const addRule = (rule: Partial<AppInstructionRule> = {}) =>
    updateRules((current) => [
      ...current,
      { id: newRuleId(), label: "", match: [], instruction: "", enabled: true, ...rule },
    ]);

  // An app an existing rule already names (switched on or not) isn't offered again.
  const lastAppCovered =
    !!lastApp &&
    rules.some((rule) =>
      rule.match.some((term) =>
        lastApp.match.some((offered) => offered.toLowerCase() === term.toLowerCase())
      )
    );
  const atLimit = rules.length >= APP_INSTRUCTION_LIMITS.rules;

  return (
    <section className="mt-8" aria-labelledby="app-instructions-title">
      <div className="mb-4">
        <h4
          id="app-instructions-title"
          className="text-[15px] font-normal! tracking-normal! text-foreground"
        >
          {t("toneStyle.appInstructions.title")}
        </h4>
        <p className="mt-1 text-[13px] text-muted-foreground">
          {t("toneStyle.appInstructions.description")}
        </p>
      </div>

      {rules.length > 0 && !useCleanupModel && (
        <InfoBox variant="warning" className="mb-4 p-3">
          <p className="text-[13px] text-foreground">{t("toneStyle.appInstructions.cleanupOff")}</p>
        </InfoBox>
      )}
      {useCleanupModel && cloudCleanup && (
        <InfoBox variant="warning" className="mb-4 p-3">
          <p className="text-[13px] text-foreground">
            {t("toneStyle.appInstructions.cloudNotice")}
          </p>
        </InfoBox>
      )}

      <div className="space-y-3">
        {rules.map((rule, index) => (
          <RuleEditor key={rule.id} rule={rule} index={index} count={rules.length} />
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {lastApp && !lastAppCovered && (
          <Button
            variant="outline"
            size="sm"
            disabled={atLimit}
            onClick={() => addRule({ label: lastApp.label, match: lastApp.match })}
          >
            <Plus className="size-4" />
            {t("toneStyle.appInstructions.addApp", { app: lastApp.label })}
          </Button>
        )}
        <Button variant="outline" size="sm" disabled={atLimit} onClick={() => addRule()}>
          <Plus className="size-4" />
          {t("toneStyle.appInstructions.addRule")}
        </Button>
      </div>
    </section>
  );
}
