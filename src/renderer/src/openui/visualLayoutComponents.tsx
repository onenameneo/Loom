import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ElementNode } from "@openuidev/lang-core";
import { defineComponent } from "@openuidev/react-lang";
import { ChevronDown } from "lucide-react";
import { Tabs as RadixTabs } from "radix-ui";
import {
  AccordionItemPropsSchema,
  AccordionPropsSchema,
  CalloutPropsSchema,
  GridPropsSchema,
  SectionPropsSchema,
  SeparatorPropsSchema,
  StackPropsSchema,
  TabItemPropsSchema,
  TabsPropsSchema,
  visualComponentSpecs,
  type AccordionItemProps,
  type TabItemProps,
} from "../../../common/openui/spec";
import { Disclosure } from "../ui/Disclosure";
import { cn } from "../ui/styles";
import { extractElementProps } from "./visualContext";

export const StackDef = defineComponent({
  name: visualComponentSpecs.Stack.name,
  props: StackPropsSchema,
  description: visualComponentSpecs.Stack.description,
  component: ({ props, renderNode, bindSource }) => {
    const dirClass = props.direction === "row" ? "oui-stack--row" : "";
    const gapClass = props.gap ? `oui-stack--gap-${props.gap}` : "";
    return (
      <div className={`oui-stack ${dirClass} ${gapClass}`.trim()} {...bindSource?.()}>
        {props.children.map((child, index) => (
          <Fragment key={index}>{renderNode(child)}</Fragment>
        ))}
      </div>
    );
  },
});

export const SectionDef = defineComponent({
  name: visualComponentSpecs.Section.name,
  props: SectionPropsSchema,
  description: visualComponentSpecs.Section.description,
  component: ({ props, renderNode, bindSource }) => (
    <section className="oui-section" {...bindSource?.()}>
      <header className="oui-section__header">
        <h4 className="oui-section__title" {...bindSource?.("title")}>
          {props.title}
        </h4>
        {props.subtitle && (
          <p className="oui-section__subtitle" {...bindSource?.("subtitle")}>
            {props.subtitle}
          </p>
        )}
      </header>
      <div className="oui-section__body">
        {props.children.map((child, index) => (
          <Fragment key={index}>{renderNode(child)}</Fragment>
        ))}
      </div>
    </section>
  ),
});

export const GridDef = defineComponent({
  name: visualComponentSpecs.Grid.name,
  props: GridPropsSchema,
  description: visualComponentSpecs.Grid.description,
  component: ({ props, renderNode, bindSource }) => {
    const cols = props.columns ? `oui-grid--cols-${Math.min(4, Math.max(1, props.columns))}` : "";
    const gap = props.gap ? `oui-grid--gap-${props.gap}` : "";
    return (
      <div className={cn("oui-grid", cols, gap)} {...bindSource?.()}>
        {props.children.map((child, index) => (
          <Fragment key={index}>{renderNode(child)}</Fragment>
        ))}
      </div>
    );
  },
});

export const TabItemDef = defineComponent({
  name: visualComponentSpecs.TabItem.name,
  props: TabItemPropsSchema,
  description: visualComponentSpecs.TabItem.description,
  component: ({ props, renderNode }) => (
    <div className="oui-tabs__panel">
      {props.children.map((child, index) => (
        <Fragment key={index}>{renderNode(child)}</Fragment>
      ))}
    </div>
  ),
});

export const TabsDef = defineComponent({
  name: visualComponentSpecs.Tabs.name,
  props: TabsPropsSchema,
  description: visualComponentSpecs.Tabs.description,
  component: ({ props, renderNode, bindSource }) => {
    const items = useMemo(
      () =>
        props.tabs.map((raw, index) => {
          const item = extractElementProps<TabItemProps>(raw as TabItemProps | ElementNode);
          const tabValue = item.value?.trim() || `${item.label}-${index}`;
          return { ...item, tabValue, raw };
        }),
      [props.tabs],
    );

    const defaultVal = useMemo(() => {
      if (props.defaultValue) {
        const matched = items.find((i) => i.tabValue === props.defaultValue || i.label === props.defaultValue);
        if (matched) return matched.tabValue;
      }
      return items[0]?.tabValue ?? "";
    }, [items, props.defaultValue]);

    const [activeValue, setActiveValue] = useState(defaultVal);

    useEffect(() => {
      if (items.length === 0) return;
      if (!items.some((i) => i.tabValue === activeValue)) {
        setActiveValue(defaultVal);
      }
    }, [activeValue, defaultVal, items]);

    if (items.length === 0) return null;

    return (
      <RadixTabs.Root className="oui-tabs" value={activeValue} onValueChange={setActiveValue} {...bindSource?.()}>
        <RadixTabs.List className="oui-tabs__list nodrag">
          {items.map((item) => (
            <RadixTabs.Trigger key={item.tabValue} value={item.tabValue} className="oui-tabs__trigger nodrag">
              {item.label}
            </RadixTabs.Trigger>
          ))}
        </RadixTabs.List>
        {items.map((item) => (
          <RadixTabs.Content key={item.tabValue} value={item.tabValue} className="oui-tabs__panel">
            {(item.children ?? []).map((child, childIdx) => (
              <Fragment key={childIdx}>{renderNode(child)}</Fragment>
            ))}
          </RadixTabs.Content>
        ))}
      </RadixTabs.Root>
    );
  },
});

export const AccordionItemDef = defineComponent({
  name: visualComponentSpecs.AccordionItem.name,
  props: AccordionItemPropsSchema,
  description: visualComponentSpecs.AccordionItem.description,
  component: ({ props, renderNode }) => (
    <div className="oui-accordion__body">
      {props.children.map((child, index) => (
        <Fragment key={index}>{renderNode(child)}</Fragment>
      ))}
    </div>
  ),
});

export const AccordionDef = defineComponent({
  name: visualComponentSpecs.Accordion.name,
  props: AccordionPropsSchema,
  description: visualComponentSpecs.Accordion.description,
  component: ({ props, renderNode, bindSource }) => {
    const items = useMemo(
      () =>
        props.items.map((raw, index) => {
          const item = extractElementProps<AccordionItemProps>(raw as AccordionItemProps | ElementNode);
          const itemValue = item.value?.trim() || `${item.title}-${index}`;
          return { ...item, itemValue };
        }),
      [props.items],
    );

    const matchedDefaultValue = useMemo(() => {
      if (!props.defaultValue) return undefined;
      return items.find((i) => i.itemValue === props.defaultValue || i.title === props.defaultValue)?.itemValue;
    }, [items, props.defaultValue]);

    const userInteractedRef = useRef(false);
    const [openItems, setOpenItems] = useState<string[]>(() => (matchedDefaultValue ? [matchedDefaultValue] : []));

    useEffect(() => {
      if (userInteractedRef.current || !matchedDefaultValue) return;
      setOpenItems((prev) => (prev.length === 0 ? [matchedDefaultValue] : prev));
    }, [matchedDefaultValue]);

    const handleToggle = useCallback(
      (itemValue: string, nextOpen: boolean) => {
        userInteractedRef.current = true;
        setOpenItems((prev) => {
          if (props.multiple) {
            return nextOpen ? (prev.includes(itemValue) ? prev : [...prev, itemValue]) : prev.filter((v) => v !== itemValue);
          }
          return nextOpen ? [itemValue] : [];
        });
      },
      [props.multiple],
    );

    if (items.length === 0) return null;

    return (
      <div className="oui-accordion" {...bindSource?.()}>
        {items.map((item) => {
          const isOpen = openItems.includes(item.itemValue);
          return (
            <Disclosure
              key={item.itemValue}
              open={isOpen}
              onOpenChange={(next) => handleToggle(item.itemValue, next)}
              className="oui-accordion__item"
              contentClassName="oui-accordion__content"
              trigger={
                <button type="button" className="oui-accordion__trigger nodrag">
                  <span>{item.title}</span>
                  <ChevronDown size={14} className="oui-accordion__chevron" aria-hidden="true" />
                </button>
              }
            >
              <div className="oui-accordion__body" hidden={!isOpen}>
                {isOpen &&
                  (item.children ?? []).map((child, childIdx) => (
                    <Fragment key={childIdx}>{renderNode(child)}</Fragment>
                  ))}
              </div>
            </Disclosure>
          );
        })}
      </div>
    );
  },
});

export const CalloutDef = defineComponent({
  name: visualComponentSpecs.Callout.name,
  props: CalloutPropsSchema,
  description: visualComponentSpecs.Callout.description,
  component: ({ props, bindSource }) => {
    const tone = props.tone ?? "neutral";
    return (
      <aside className={`oui-callout oui-callout--tone-${tone}`} {...bindSource?.()}>
        <div className="oui-callout__title" {...bindSource?.("title")}>
          {props.title}
        </div>
        {props.body && (
          <p className="oui-callout__body" {...bindSource?.("body")}>
            {props.body}
          </p>
        )}
      </aside>
    );
  },
});

export const SeparatorDef = defineComponent({
  name: visualComponentSpecs.Separator.name,
  props: SeparatorPropsSchema,
  description: visualComponentSpecs.Separator.description,
  component: ({ props, bindSource }) => (
    <div className="oui-separator" role="separator" aria-label={props.label} {...bindSource?.()}>
      <span className="oui-separator__line" aria-hidden="true" />
      {props.label && <span className="oui-separator__label">{props.label}</span>}
      {props.label && <span className="oui-separator__line" aria-hidden="true" />}
    </div>
  ),
});
