import { ToggleGroup } from "radix-ui";
import { useI18n } from "../i18n/I18nProvider";

export function McpTransportToggle({ value, onChange }: { value: "stdio" | "streamable-http"; onChange: (value: "stdio" | "streamable-http") => void }) {
  const { t } = useI18n();
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(next) => { if (next === "stdio" || next === "streamable-http") onChange(next); }}
      className="mcp-segmented"
      aria-label={t("settings.mcpType")}
    >
      <ToggleGroup.Item value="stdio" className="mcp-segmented__item">{t("settings.transportStdio")}</ToggleGroup.Item>
      <ToggleGroup.Item value="streamable-http" className="mcp-segmented__item">{t("settings.transportHttp")}</ToggleGroup.Item>
    </ToggleGroup.Root>
  );
}
