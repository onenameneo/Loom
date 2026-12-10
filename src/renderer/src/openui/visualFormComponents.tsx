import { createContext, Fragment, useCallback, useContext, useEffect, useId, useMemo, useRef, type FormEvent } from "react";
import { BuiltinActionType, isElementNode, parseStructuredRules } from "@openuidev/lang-core";
import {
  defineComponent,
  FormNameContext,
  FormValidationContext,
  useCreateFormValidation,
  useFormName,
  useFormValidation,
  useGetFieldValue,
  useIsStreaming,
  useSetDefaultValue,
  useSetFieldValue,
  useStateField,
  useTriggerAction,
} from "@openuidev/react-lang";
import { Slider as RadixSlider, Switch as RadixSwitch } from "radix-ui";
import {
  ButtonPropsSchema,
  CheckboxPropsSchema,
  FormControlPropsSchema,
  FormPropsSchema,
  InputPropsSchema,
  SelectPropsSchema,
  SliderPropsSchema,
  SwitchPropsSchema,
  TextAreaPropsSchema,
  visualComponentSpecs,
  type FormRules,
  type SelectOption,
} from "../../../common/openui/spec";
import { useI18n } from "../i18n/I18nProvider";
import { LoomCheckbox, LoomSelect, LoomSelectItem } from "../ui/controls";
import { buttonClassName, cn, fieldClassName } from "../ui/styles";
import { useOpenUiVisualContext } from "./visualContext";

const FormControlFieldContext = createContext<{ wrapped: boolean; controlId?: string; label?: string }>({
  wrapped: false,
});

function nodeContainsButton(node: unknown): boolean {
  if (!isElementNode(node)) return false;
  if (node.typeName === "Button") return true;
  const children = (node.props as { children?: unknown[] })?.children;
  return Array.isArray(children) ? children.some(nodeContainsButton) : false;
}

function useOpenUiField<T>(
  name: string,
  componentType: string,
  rawValue: unknown,
  fallbackValue: T,
  rules?: FormRules,
) {
  const formName = useFormName();
  const getFieldValue = useGetFieldValue();
  const setFieldValue = useSetFieldValue();
  const validation = useFormValidation();
  const isStreaming = useIsStreaming();
  const field = useStateField(name, rawValue);
  const parsedRules = useMemo(() => (rules ? parseStructuredRules(rules) : []), [rules]);

  const currentValue = (field.value !== undefined && field.value !== null ? field.value : fallbackValue) as T;
  const latestValueRef = useRef<T>(currentValue);
  latestValueRef.current = currentValue;

  const existingFormVal = getFieldValue(formName, name);
  const literalDefault = !field.isReactive && rawValue !== undefined && typeof rawValue !== "object" ? rawValue : undefined;

  useSetDefaultValue({
    formName,
    componentType,
    name,
    existingValue: existingFormVal,
    defaultValue: literalDefault,
  });

  // Mirror reactive $var values into enclosing Form state so ToAssistant receives complete formState.
  useEffect(() => {
    if (!isStreaming && formName && field.isReactive && field.value !== undefined) {
      setFieldValue(formName, componentType, name, field.value);
    }
  }, [componentType, field.isReactive, field.value, formName, isStreaming, name, setFieldValue]);

  useEffect(() => {
    if (!validation || parsedRules.length === 0) return;
    validation.registerField(name, parsedRules, () => latestValueRef.current);
    return () => {
      validation.unregisterField(name);
    };
  }, [name, parsedRules, validation]);

  const setValue = useCallback(
    (next: T) => {
      field.setValue(next);
      if (validation && parsedRules.length > 0) {
        validation.validateField(name, next, parsedRules);
      }
    },
    [field, name, parsedRules, validation],
  );

  const error = validation?.getFieldError(name);
  return { value: currentValue, setValue, error, formName, validation, isStreaming };
}

function normalizeSelectOptions(options: SelectOption[]): Array<{ value: string; label: string }> {
  const seen = new Set<string>();
  const result: Array<{ value: string; label: string }> = [];
  for (const option of options) {
    const normalized = typeof option === "string" ? { value: option, label: option } : option;
    if (!normalized.value || seen.has(normalized.value)) continue;
    seen.add(normalized.value);
    result.push(normalized);
  }
  return result;
}

export const FormDef = defineComponent({
  name: visualComponentSpecs.Form.name,
  props: FormPropsSchema,
  description: visualComponentSpecs.Form.description,
  component: ({ props, renderNode, bindSource }) => {
    const { t } = useI18n();
    const { canSubmitFollowUp } = useOpenUiVisualContext();
    const validation = useCreateFormValidation();
    const triggerAction = useTriggerAction();
    const isStreaming = useIsStreaming();

    const hasInlineButton = useMemo(() => props.children.some(nodeContainsButton), [props.children]);
    const submitLabel = props.submitLabel?.trim() || t("message.openuiFormSubmit");
    const submitDisabled = isStreaming || !canSubmitFollowUp;

    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (submitDisabled) return;
      if (!validation.validateForm()) return;
      void triggerAction(submitLabel, props.name, props.action);
    };

    return (
      <FormNameContext.Provider value={props.name}>
        <FormValidationContext.Provider value={validation}>
          <form className="oui-form" onSubmit={handleSubmit} noValidate {...bindSource?.()}>
            <div className="oui-form__fields">
              {props.children.map((child, index) => (
                <Fragment key={index}>{renderNode(child)}</Fragment>
              ))}
            </div>
            {!hasInlineButton && (
              <div className="oui-form__footer">
                {submitDisabled && isStreaming && (
                  <span className="oui-form__busy-hint">{t("message.openuiFormBusyHint")}</span>
                )}
                <button type="submit" className={buttonClassName("primary", "nodrag")} disabled={submitDisabled}>
                  {submitLabel}
                </button>
              </div>
            )}
          </form>
        </FormValidationContext.Provider>
      </FormNameContext.Provider>
    );
  },
});

export const FormControlDef = defineComponent({
  name: visualComponentSpecs.FormControl.name,
  props: FormControlPropsSchema,
  description: visualComponentSpecs.FormControl.description,
  component: ({ props, renderNode, bindSource }) => {
    const controlId = useId();
    const validation = useFormValidation();
    const fieldName = isElementNode(props.field)
      ? String((props.field.props as { name?: unknown })?.name ?? "")
      : String((props.field as { name?: unknown })?.name ?? "");
    const fieldError = fieldName ? validation?.getFieldError(fieldName) : undefined;
    const contextVal = useMemo(
      () => ({ wrapped: true, controlId, label: props.label }),
      [controlId, props.label],
    );

    return (
      <div className="oui-field" {...bindSource?.()}>
        <label htmlFor={controlId} className="oui-field__label" {...bindSource?.("label")}>
          {props.label}
        </label>
        <FormControlFieldContext.Provider value={contextVal}>
          {renderNode(props.field)}
        </FormControlFieldContext.Provider>
        {props.hint && !fieldError && (
          <span className="oui-field__hint" {...bindSource?.("hint")}>
            {props.hint}
          </span>
        )}
        {fieldError && (
          <span className="oui-field__error" role="alert">
            {fieldError}
          </span>
        )}
      </div>
    );
  },
});

export const InputDef = defineComponent({
  name: visualComponentSpecs.Input.name,
  props: InputPropsSchema,
  description: visualComponentSpecs.Input.description,
  component: ({ props, bindSource }) => {
    const { wrapped, controlId } = useContext(FormControlFieldContext);
    const { value, setValue, error, isStreaming } = useOpenUiField<string>(
      props.name,
      "Input",
      props.value,
      "",
      props.rules,
    );
    const displayValue = value === undefined || value === null ? "" : String(value);
    return (
      <div className="oui-field" {...bindSource?.()}>
        <input
          id={controlId}
          type={props.type ?? "text"}
          name={props.name}
          className={cn(fieldClassName, "oui-input nodrag")}
          placeholder={props.placeholder}
          value={displayValue}
          disabled={isStreaming}
          aria-invalid={Boolean(error)}
          onChange={(e) => setValue(e.target.value)}
        />
        {!wrapped && error && (
          <span className="oui-field__error" role="alert">
            {error}
          </span>
        )}
      </div>
    );
  },
});

export const TextAreaDef = defineComponent({
  name: visualComponentSpecs.TextArea.name,
  props: TextAreaPropsSchema,
  description: visualComponentSpecs.TextArea.description,
  component: ({ props, bindSource }) => {
    const { wrapped, controlId } = useContext(FormControlFieldContext);
    const { value, setValue, error, isStreaming } = useOpenUiField<string>(
      props.name,
      "TextArea",
      props.value,
      "",
      props.rules,
    );
    const displayValue = value === undefined || value === null ? "" : String(value);
    return (
      <div className="oui-field" {...bindSource?.()}>
        <textarea
          id={controlId}
          name={props.name}
          rows={props.rows ?? 3}
          className={cn(fieldClassName, "oui-textarea nodrag")}
          placeholder={props.placeholder}
          value={displayValue}
          disabled={isStreaming}
          aria-invalid={Boolean(error)}
          onChange={(e) => setValue(e.target.value)}
        />
        {!wrapped && error && (
          <span className="oui-field__error" role="alert">
            {error}
          </span>
        )}
      </div>
    );
  },
});

export const SelectDef = defineComponent({
  name: visualComponentSpecs.Select.name,
  props: SelectPropsSchema,
  description: visualComponentSpecs.Select.description,
  component: ({ props, bindSource }) => {
    const { t } = useI18n();
    const { wrapped, controlId, label } = useContext(FormControlFieldContext);
    const options = useMemo(() => normalizeSelectOptions(props.options), [props.options]);
    const { value, setValue, error, isStreaming } = useOpenUiField<string>(
      props.name,
      "Select",
      props.value,
      "",
      props.rules,
    );
    return (
      <div className="oui-field nodrag" {...bindSource?.()}>
        <LoomSelect
          id={controlId}
          value={value}
          onValueChange={setValue}
          placeholder={props.placeholder ?? t("message.openuiSelectPlaceholder")}
          ariaLabel={label ?? props.name}
          disabled={isStreaming}
        >
          {options.map((opt) => (
            <LoomSelectItem key={opt.value} value={opt.value}>
              {opt.label}
            </LoomSelectItem>
          ))}
        </LoomSelect>
        {!wrapped && error && (
          <span className="oui-field__error" role="alert">
            {error}
          </span>
        )}
      </div>
    );
  },
});

export const CheckboxDef = defineComponent({
  name: visualComponentSpecs.Checkbox.name,
  props: CheckboxPropsSchema,
  description: visualComponentSpecs.Checkbox.description,
  component: ({ props, bindSource }) => {
    const generatedId = useId();
    const { wrapped, controlId } = useContext(FormControlFieldContext);
    const id = controlId ?? generatedId;
    const { value, setValue, error, isStreaming } = useOpenUiField<boolean>(
      props.name,
      "Checkbox",
      props.checked,
      false,
      props.rules,
    );
    return (
      <div className="oui-field" {...bindSource?.()}>
        <div className="oui-check nodrag">
          <LoomCheckbox
            id={id}
            checked={Boolean(value)}
            onCheckedChange={setValue}
            disabled={isStreaming}
            ariaLabel={props.label}
          />
          <label htmlFor={id} className="oui-check__label">
            {props.label}
          </label>
        </div>
        {!wrapped && error && (
          <span className="oui-field__error" role="alert">
            {error}
          </span>
        )}
      </div>
    );
  },
});

export const SwitchDef = defineComponent({
  name: visualComponentSpecs.Switch.name,
  props: SwitchPropsSchema,
  description: visualComponentSpecs.Switch.description,
  component: ({ props, bindSource }) => {
    const generatedId = useId();
    const { controlId } = useContext(FormControlFieldContext);
    const id = controlId ?? generatedId;
    const { value, setValue, isStreaming } = useOpenUiField<boolean>(
      props.name,
      "Switch",
      props.checked,
      false,
    );
    return (
      <div className="oui-switch-row nodrag" {...bindSource?.()}>
        <label htmlFor={id} className="oui-switch-row__label">
          {props.label}
        </label>
        <RadixSwitch.Root
          id={id}
          className="oui-switch nodrag"
          checked={Boolean(value)}
          onCheckedChange={setValue}
          disabled={isStreaming}
        >
          <RadixSwitch.Thumb className="oui-switch__thumb" />
        </RadixSwitch.Root>
      </div>
    );
  },
});

export const SliderDef = defineComponent({
  name: visualComponentSpecs.Slider.name,
  props: SliderPropsSchema,
  description: visualComponentSpecs.Slider.description,
  component: ({ props, bindSource }) => {
    const { controlId, label } = useContext(FormControlFieldContext);
    const step = props.step && props.step > 0 ? props.step : 1;
    const rawMin = props.min ?? 0;
    const rawMax = props.max ?? 100;
    const min = Math.min(rawMin, rawMax);
    const max = rawMax === rawMin ? min + step : Math.max(rawMin, rawMax);
    const { value, setValue, isStreaming } = useOpenUiField<number>(
      props.name,
      "Slider",
      props.value,
      min,
    );
    const numeric = typeof value === "number" && Number.isFinite(value) ? value : min;
    const clamped = Math.min(max, Math.max(min, numeric));
    const displayLabel = props.label ?? label ?? props.name;

    return (
      <div className="oui-slider-wrap nodrag" {...bindSource?.()}>
        <div className="oui-slider-wrap__head">
          <span className="oui-slider-wrap__label">{displayLabel}</span>
          <span className="oui-slider-wrap__value">{clamped}</span>
        </div>
        <RadixSlider.Root
          className="oui-slider nodrag"
          min={min}
          max={max}
          step={step}
          value={[clamped]}
          disabled={isStreaming}
          aria-label={displayLabel}
          onValueChange={(next) => {
            if (typeof next[0] === "number" && Number.isFinite(next[0])) {
              setValue(next[0]);
            }
          }}
        >
          <RadixSlider.Track className="oui-slider__track">
            <RadixSlider.Range className="oui-slider__range" />
          </RadixSlider.Track>
          <RadixSlider.Thumb id={controlId} className="oui-slider__thumb" aria-label={displayLabel} />
        </RadixSlider.Root>
      </div>
    );
  },
});

export const ButtonDef = defineComponent({
  name: visualComponentSpecs.Button.name,
  props: ButtonPropsSchema,
  description: visualComponentSpecs.Button.description,
  component: ({ props, bindSource }) => {
    const { canSubmitFollowUp } = useOpenUiVisualContext();
    const formName = useFormName();
    const validation = useFormValidation();
    const triggerAction = useTriggerAction();
    const isStreaming = useIsStreaming();
    const disabled = isStreaming || !canSubmitFollowUp;

    const handleClick = () => {
      if (disabled) return;
      if (validation && !validation.validateForm()) return;
      void triggerAction(props.label, formName, props.action ?? { type: BuiltinActionType.ContinueConversation });
    };

    return (
      <button
        type="button"
        className={buttonClassName(props.variant === "primary" ? "primary" : "default", "oui-btn nodrag")}
        disabled={disabled}
        onClick={handleClick}
        {...bindSource?.()}
      >
        {props.label}
      </button>
    );
  },
});
