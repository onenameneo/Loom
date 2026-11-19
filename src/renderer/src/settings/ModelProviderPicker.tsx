import { LoomSearchableSelect } from "../ui/controls";
import { useI18n } from "../i18n/I18nProvider";
import type { RendererProvider } from "./modelCatalogState";

export function ModelProviderPicker({
  providers,
  value,
  onChange,
  disabled,
  placeholder,
  ariaLabel,
  searchPlaceholder,
  emptyLabel,
}: {
  providers: RendererProvider[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder: string;
  ariaLabel: string;
  searchPlaceholder?: string;
  emptyLabel?: string;
}) {
  const { t } = useI18n();
  return (
    <LoomSearchableSelect
      value={value}
      onValueChange={onChange}
      options={providers.map((provider) => ({
        value: provider.id,
        label: provider.name,
        secondary: provider.id,
        keywords: (provider.authMethods ?? []).map((method) => method.label).join(" "),
      }))}
      placeholder={placeholder}
      searchPlaceholder={searchPlaceholder ?? t("settings.searchProvider")}
      emptyLabel={emptyLabel ?? t("settings.noMatchingProvider")}
      ariaLabel={ariaLabel}
      disabled={disabled}
    />
  );
}
