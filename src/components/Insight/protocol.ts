// The parts of the Chrome DevTools Protocol the developer tools read. Only
// the fields actually used are spelled out; the protocol sends more.
// https://chromedevtools.github.io/devtools-protocol/

/** A protocol payload nobody has spelled out a type for. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Payload = any;

export interface RemoteObject {
  type: string;
  subtype?: string;
  className?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
  preview?: ObjectPreview;
}

export interface ObjectPreview {
  type: string;
  subtype?: string;
  description?: string;
  overflow: boolean;
  properties: PropertyPreview[];
  entries?: EntryPreview[];
}

export interface PropertyPreview {
  name: string;
  type: string;
  subtype?: string;
  value?: string;
  valuePreview?: ObjectPreview;
}

export interface EntryPreview {
  key?: ObjectPreview;
  value: ObjectPreview;
}

export interface PropertyDescriptor {
  name: string;
  value?: RemoteObject;
  get?: RemoteObject;
  set?: RemoteObject;
  enumerable?: boolean;
  isOwn?: boolean;
  wasThrown?: boolean;
  symbol?: RemoteObject;
}

export interface CallFrame {
  functionName: string;
  scriptId: string;
  url: string;
  lineNumber: number;
  columnNumber: number;
}

export interface StackTrace {
  description?: string;
  callFrames: CallFrame[];
  parent?: StackTrace;
}

export interface ExceptionDetails {
  exceptionId: number;
  text: string;
  lineNumber: number;
  columnNumber: number;
  scriptId?: string;
  url?: string;
  stackTrace?: StackTrace;
  exception?: RemoteObject;
}

export interface EvaluateResult {
  result: RemoteObject;
  exceptionDetails?: ExceptionDetails;
}

export interface DomNode {
  nodeId: number;
  parentId?: number;
  backendNodeId: number;
  nodeType: number;
  nodeName: string;
  localName: string;
  nodeValue: string;
  childNodeCount?: number;
  children?: DomNode[];
  attributes?: string[];
  documentURL?: string;
  frameId?: string;
  contentDocument?: DomNode;
  shadowRoots?: DomNode[];
  shadowRootType?: string;
  pseudoType?: string;
  pseudoElements?: DomNode[];
  templateContent?: DomNode;
  publicId?: string;
  systemId?: string;
}

export interface Location {
  scriptId: string;
  lineNumber: number;
  columnNumber?: number;
}

export interface Scope {
  type: string;
  object: RemoteObject;
  name?: string;
}

export interface DebuggerCallFrame {
  callFrameId: string;
  functionName: string;
  location: Location;
  url: string;
  scopeChain: Scope[];
  this: RemoteObject;
  returnValue?: RemoteObject;
}

export interface CssProperty {
  name: string;
  value: string;
  important?: boolean;
  implicit?: boolean;
  text?: string;
  parsedOk?: boolean;
  disabled?: boolean;
  range?: SourceRange;
}

export interface SourceRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface CssStyle {
  styleSheetId?: string;
  cssProperties: CssProperty[];
  shorthandEntries?: { name: string; value: string; important?: boolean }[];
  cssText?: string;
  range?: SourceRange;
}

export interface CssRule {
  styleSheetId?: string;
  selectorList: { selectors: { text: string }[]; text: string };
  origin: string;
  style: CssStyle;
  media?: { text: string }[];
  supports?: { text: string }[];
  layers?: { text: string }[];
  containerQueries?: { text: string }[];
}

export interface RuleMatch {
  rule: CssRule;
  matchingSelectors: number[];
}

export interface MatchedStyles {
  inlineStyle?: CssStyle;
  attributesStyle?: CssStyle;
  matchedCSSRules?: RuleMatch[];
  pseudoElements?: { pseudoType: string; pseudoIdentifier?: string; matches: RuleMatch[] }[];
  inherited?: { inlineStyle?: CssStyle; matchedCSSRules: RuleMatch[] }[];
}

export interface StyleSheetHeader {
  styleSheetId: string;
  frameId: string;
  sourceURL: string;
  origin: string;
  title: string;
  isInline: boolean;
  startLine: number;
  startColumn: number;
  length: number;
  sourceMapURL?: string;
}

export interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  size: number;
  httpOnly: boolean;
  secure: boolean;
  session: boolean;
  sameSite?: string;
  priority?: string;
  partitionKey?: unknown;
}

export interface FrameTree {
  frame: { id: string; parentId?: string; url: string; securityOrigin: string; name?: string; mimeType?: string };
  childFrames?: FrameTree[];
}

/** Chrome's own element-highlight colours. */
export const HIGHLIGHT_CONFIG = {
  showInfo: true,
  showStyles: true,
  showRulers: false,
  showAccessibilityInfo: true,
  showExtensionLines: false,
  contentColor: { r: 111, g: 168, b: 220, a: 0.66 },
  paddingColor: { r: 147, g: 196, b: 125, a: 0.55 },
  borderColor: { r: 255, g: 229, b: 153, a: 0.66 },
  marginColor: { r: 246, g: 178, b: 107, a: 0.66 },
  eventTargetColor: { r: 255, g: 196, b: 196, a: 0.66 },
  shapeColor: { r: 96, g: 82, b: 177, a: 0.8 },
  shapeMarginColor: { r: 96, g: 82, b: 127, a: 0.6 },
  cssGridColor: { r: 255, g: 0, b: 0, a: 1 },
};
