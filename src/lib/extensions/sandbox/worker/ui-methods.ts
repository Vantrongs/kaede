import type { Factory } from "./ui-protocol.ts";

export const Methods = {
  "SafeContainerElement"      : "setText getText",
  "SafeListElement"           : "createItem",
  "SafeTableHeaderCellElement": "setColspan setRowspan setHeaders setScope",
  "SafeTableCellElement"      : "setColspan setRowspan setHeaders",
  "SafeVoidElement"           : "",
  "SafeButtonElement"         : "getValue setType setDisabled setName setValue",
  "SafeInputElement"          : "setType setValue getValue setPlaceholder setDisabled " +
    "setReadonly setRequired setChecked getChecked setMin setMax setStep setMinLength " +
    "setMaxLength setMultiple setPattern setAutocomplete setAutofocus setName setInputMode " +
    "setEnterKeyHint",
  "SafeSelectElement": "setAutocomplete setValue getValue setDisabled setRequired setMultiple " +
    "setName",
  "SafeOptionElement"  : "getValue setValue setSelected setDisabled setLabel",
  "SafeOptgroupElement": "setLabel setDisabled",
  "SafeTextareaElement": "setValue getValue setPlaceholder setDisabled setReadonly setRequired " +
    "setMinLength setMaxLength setRows setCols setWrap setName setAutocomplete",
  "SafeLabelElement"   : "setFor",
  "SafeFieldsetElement": "setDisabled",
  "SafeImageElement"   : "setSrc setAlt setWidth setHeight setLoading",
  "SafeVideoElement"   : "setSrc setWidth setHeight setControls setAutoplay setLoop setMuted " +
    "setPoster",
  "SafeAudioElement"   : "setSrc setControls setAutoplay setLoop setMuted",
  "SafeSourceElement"  : "setSrc setType",
  "SafeTrackElement"   : "setSrc setKind setSrclang setLabel setDefault",
  "SafeCanvasElement"  : "setWidth setHeight",
  "SafeAnchorElement"  : "setHref",
  "SafeDetailsElement" : "setOpen",
  "SafeDialogElement"  : "setOpen",
  "SafeProgressElement": "setValue setMax",
  "SafeMeterElement"   : "setLow setHigh setOptimum setValue setMin setMax",
  "SafeOutputElement"  : "setValue getValue setFor setName",
  "SafeTextNode"       : "setText getText",
  "SafeStyleSheet"     : "setCSS getCSS",
  "SafeElement"        : "setClass getClass setId getId setTitle setRole setTabIndex setHidden " +
    "setLang setDir setSpellcheck setData getData setAria getAria",
  "SafeDescriptionListElement": "createTerm createDescription",
} as const;

export const Factories = {
  "createBdi"        : "SafeContainerElement",
  "createDiv"        : "SafeContainerElement",
  "createSpan"       : "SafeContainerElement",
  "createSection"    : "SafeContainerElement",
  "createArticle"    : "SafeContainerElement",
  "createNav"        : "SafeContainerElement",
  "createHeader"     : "SafeContainerElement",
  "createFooter"     : "SafeContainerElement",
  "createMain"       : "SafeContainerElement",
  "createAside"      : "SafeContainerElement",
  "createFigure"     : "SafeContainerElement",
  "createFigcaption" : "SafeContainerElement",
  "createParagraph"  : "SafeContainerElement",
  "createHeading"    : "SafeContainerElement",
  "createFormatting" : "SafeContainerElement",
  "createBlockquote" : "SafeContainerElement",
  "createPre"        : "SafeContainerElement",
  "createList"       : "SafeListElement",
  "createListItem"   : "SafeContainerElement",
  "createTerm"       : "SafeContainerElement",
  "createDescription": "SafeContainerElement",
  "createTable"      : "SafeContainerElement",
  "createThead"      : "SafeContainerElement",
  "createTbody"      : "SafeContainerElement",
  "createTfoot"      : "SafeContainerElement",
  "createTr"         : "SafeContainerElement",
  "createTh"         : "SafeTableHeaderCellElement",
  "createTd"         : "SafeTableCellElement",
  "createCaption"    : "SafeContainerElement",
  "createColgroup"   : "SafeContainerElement",
  "createCol"        : "SafeVoidElement",
  "createButton"     : "SafeButtonElement",
  "createInput"      : "SafeInputElement",
  "createSelect"     : "SafeSelectElement",
  "createOption"     : "SafeOptionElement",
  "createOptgroup"   : "SafeOptgroupElement",
  "createTextarea"   : "SafeTextareaElement",
  "createLabel"      : "SafeLabelElement",
  "createFieldset"   : "SafeFieldsetElement",
  "createLegend"     : "SafeContainerElement",
  "createImage"      : "SafeImageElement",
  "createVideo"      : "SafeVideoElement",
  "createAudio"      : "SafeAudioElement",
  "createSource"     : "SafeSourceElement",
  "createTrack"      : "SafeTrackElement",
  "createPicture"    : "SafeContainerElement",
  "createCanvas"     : "SafeCanvasElement",
  "createAnchor"     : "SafeAnchorElement",
  "createDetails"    : "SafeDetailsElement",
  "createSummary"    : "SafeContainerElement",
  "createDialog"     : "SafeDialogElement",
  "createHr"         : "SafeVoidElement",
  "createBr"         : "SafeVoidElement",
  "createWbr"        : "SafeVoidElement",
  "createProgress"   : "SafeProgressElement",
  "createMeter"      : "SafeMeterElement",
  "createOutput"     : "SafeOutputElement",
  "createTime"       : "SafeContainerElement",
  "createData"       : "SafeContainerElement",
  "createRuby"       : "SafeContainerElement",
  "createRt"         : "SafeContainerElement",
  "createRp"         : "SafeContainerElement",
  "createTextNode"   : "SafeTextNode",
  "createStyle"      : "SafeStyleSheet",
} as const satisfies Record<Factory, keyof typeof Methods>;

export function bindWrapperMethods(prototypes: Set<object>): void {
  // Bind on first access so each wrapper pays only for methods the guest actually uses.
  for (const proto of prototypes) {
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(proto))) {
      if (typeof descriptor.value !== "function") continue;
      const bound = new WeakMap<object, (...arguments_: never[]) => unknown>;

      Object.defineProperty(proto, key, {
        "enumerable": true,
        get(this: object) {
          const existing = bound.get(this);

          if (existing) return existing;
          const method = Object.freeze(descriptor.value.bind(this));

          bound.set(this, method);

          return method;
        },
      });
    }
  }
}
