import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Brain, Check, ChevronDown, Loader2, RefreshCw, Search } from "lucide-react";
import { Slider } from "radix-ui";
import type { ThinkingLevel } from "../env";
import { useI18n } from "../i18n/I18nProvider";

export interface ModelSwitcherOption {
  id: string;
  name?: string;
  providerId?: string;
  detail?: string;
  isDefault?: boolean;
  legacy?: boolean;
}

const SEARCH_THRESHOLD = 8;

export function ModelSwitcher({
  model,
  pendingModel,
  options,
  onSelect,
  thinkingLevel,
  thinkingOptions = [],
  onSelectThinking,
  showThinking = false,
  disabled = false,
  loading = false,
  pending = false,
  defaultLabel,
  preferOptionName = false,
  closeOnSelect,
  searchable,
  onOpen,
  onRefresh,
  footerHint,
}: {
  model?: string;
  pendingModel?: string;
  options: ModelSwitcherOption[];
  onSelect: (id: string) => void;
  thinkingLevel?: ThinkingLevel;
  thinkingOptions?: ThinkingLevel[];
  onSelectThinking?: (level: ThinkingLevel) => void;
  showThinking?: boolean;
  disabled?: boolean;
  loading?: boolean;
  pending?: boolean;
  defaultLabel?: string;
  preferOptionName?: boolean;
  closeOnSelect?: boolean;
  searchable?: boolean;
  onOpen?: () => void;
  onRefresh?: () => void;
  footerHint?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const effectiveModel = pendingModel ?? model;
  const shouldCloseOnSelect = closeOnSelect ?? !showThinking;

  const displayOptions = useMemo<ModelSwitcherOption[]>(() => {
    if (effectiveModel && !options.some((item) => item.id === effectiveModel)) {
      return [{ id: effectiveModel, name: effectiveModel }, ...options];
    }
    return options;
  }, [effectiveModel, options]);

  const showSearch = searchable ?? displayOptions.length > SEARCH_THRESHOLD;
  const trimmedQuery = query.trim().toLowerCase();

  const filteredOptions = useMemo(() => {
    if (!showSearch || !trimmedQuery) return displayOptions;
    return displayOptions.filter((item) => {
      const haystack = [item.name, item.id, item.detail, item.providerId]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(trimmedQuery);
    });
  }, [displayOptions, showSearch, trimmedQuery]);

  const matchedOption = effectiveModel ? options.find((item) => item.id === effectiveModel) : undefined;
  const defaultOption = options.find((item) => item.isDefault);
  const modelLabel = effectiveModel
    ? preferOptionName && matchedOption?.name
      ? matchedOption.name
      : effectiveModel
    : defaultOption
      ? defaultOption.name || defaultOption.id
      : options.length > 0 || onOpen
        ? (defaultLabel ?? t("composer.defaultModel"))
        : loading
          ? t("composer.loadingModels")
          : t("composer.noModels");

  const defaultLevel = thinkingOptions.find((level) => level !== "off") ?? "off";
  const effectiveThinkingLevel = thinkingLevel && thinkingOptions.includes(thinkingLevel) ? thinkingLevel : defaultLevel;
  const thinkingActiveIndex = Math.max(0, thinkingOptions.indexOf(effectiveThinkingLevel));
  const thinkingDisabled = thinkingOptions.length <= 1;

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      if (showSearch) searchRef.current?.focus();
      else menuRef.current?.focus();
    });
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open, showSearch]);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  useEffect(() => {
    setActive((current) => (filteredOptions.length === 0 ? 0 : Math.min(current, filteredOptions.length - 1)));
  }, [filteredOptions.length]);

  function openMenu() {
    if (!open) onOpen?.();
    const selectedIndex = effectiveModel ? displayOptions.findIndex((item) => item.id === effectiveModel) : -1;
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }

  function selectModel(id: string) {
    if (pending) return;
    if (id === model && !pendingModel) {
      setOpen(false);
      return;
    }
    onSelect(id);
    if (shouldCloseOnSelect) setOpen(false);
  }

  function selectThinkingIndex(index: number) {
    const level = thinkingOptions[index];
    if (level) onSelectThinking?.(level);
  }

  const buttonTitle = showThinking ? `${modelLabel} · ${effectiveThinkingLevel}` : modelLabel;
  const isBusy = pending || loading;
  const showToolbar = showSearch || Boolean(onRefresh);

  return (
    <div className="model-switcher-root nodrag" ref={rootRef}>
      <button
        type="button"
        className={`model-switcher ${open ? "is-open" : ""} ${pending ? "is-pending" : ""}`}
        title={buttonTitle}
        aria-label={buttonTitle}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={isBusy || undefined}
        disabled={disabled || pending}
        onClick={() => {
          if (open) setOpen(false);
          else openMenu();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openMenu();
          }
        }}
      >
        {pending && <Loader2 size={12} className="model-switcher__spinner" aria-hidden="true" />}
        <span className="model-switcher__label">{modelLabel}</span>
        {showThinking && <span className="model-switcher__thinking">{effectiveThinkingLevel}</span>}
        <ChevronDown size={13} />
      </button>
      {open && (
        <div
          ref={menuRef}
          className="composer-popover model-switcher-menu"
          role="menu"
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setOpen(false);
              return;
            }
            if (!filteredOptions.length) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((index) => (index + 1) % filteredOptions.length);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((index) => (index - 1 + filteredOptions.length) % filteredOptions.length);
            } else if (event.key === "Enter") {
              event.preventDefault();
              const item = filteredOptions[active];
              if (item) selectModel(item.id);
            }
          }}
        >
          {showToolbar && (
            <div className="model-switcher-toolbar">
              {showSearch ? (
                <div className="model-switcher-search">
                  <Search size={12} aria-hidden="true" />
                  <input
                    ref={searchRef}
                    type="text"
                    className="model-switcher-search__input"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setActive(0);
                    }}
                    placeholder={t("composer.searchModels")}
                    aria-label={t("composer.searchModels")}
                  />
                </div>
              ) : (
                <span className="model-switcher-toolbar__spacer" />
              )}
              {onRefresh && (
                <button
                  type="button"
                  className="model-switcher-refresh"
                  aria-label={t("composer.refreshModels")}
                  title={t("composer.refreshModels")}
                  disabled={loading}
                  onClick={() => onRefresh()}
                >
                  <RefreshCw size={12} className={loading ? "model-switcher__spinner" : undefined} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          <div className="model-switcher-list nowheel" id={listId} role="group" aria-label="Models">
            {filteredOptions.length === 0 && (
              <div className="cmd-empty">
                {trimmedQuery
                  ? t("composer.noMatchingModels")
                  : loading
                    ? t("composer.loadingModels")
                    : t("composer.noModels")}
              </div>
            )}
            {filteredOptions.map((item, index) => {
              const isSelected = Boolean(effectiveModel && item.id === effectiveModel);
              const subtext = item.detail || item.providerId;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  data-selected={isSelected ? "true" : undefined}
                  className={`cmd-row model-switcher-item ${index === active ? "is-active" : ""} ${isSelected ? "is-selected" : ""}`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => selectModel(item.id)}
                >
                  <span className="model-switcher-item__main">
                    <span className="model-switcher-item__name">{item.name || item.id}</span>
                    {isSelected && <Check size={13} className="model-switcher-item__check" aria-hidden="true" />}
                  </span>
                  {subtext && <small className="model-switcher-item__detail">{subtext}</small>}
                </button>
              );
            })}
          </div>
          {footerHint && <div className="model-switcher-footer">{footerHint}</div>}
          {showThinking && onSelectThinking && (
            <div className="model-switcher-thinking" role="group" aria-label="Thinking">
              <div className="model-switcher-thinking-label">
                <Brain size={15} />
                <span>Thinking</span>
                <small>({effectiveThinkingLevel})</small>
              </div>
              <div className="model-switcher-thinking-slider-shell">
                <Slider.Root
                  className="model-switcher-thinking-slider"
                  aria-label="Thinking level"
                  min={0}
                  max={Math.max(1, thinkingOptions.length - 1)}
                  step={1}
                  value={[thinkingActiveIndex]}
                  disabled={thinkingDisabled}
                  onValueChange={([next]) => selectThinkingIndex(next ?? 0)}
                >
                  <Slider.Track className="model-switcher-thinking-slider-track">
                    <Slider.Range className="model-switcher-thinking-slider-range" />
                  </Slider.Track>
                  <Slider.Thumb className="model-switcher-thinking-slider-thumb" title={`Thinking ${effectiveThinkingLevel}`} />
                </Slider.Root>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
