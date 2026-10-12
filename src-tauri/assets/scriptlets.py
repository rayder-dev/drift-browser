# -*- coding: utf-8 -*-
"""Curated scriptlet set, authored in adblock-rust's supported function style.

Each entry is (name, [aliases], source). The source MUST begin with
`function <name>(` — adblock-rust's `extract_function_name` keys off that and
invokes it with the filter's arguments already stringified as JS literals.

Naming follows uBlock Origin's scriptlet names and aliases exactly, because
that is what the filter lists reference in `##+js(...)`.
"""

# Shared helpers, injected as dependencies of the scriptlets that need them.
# `fn/javascript` is adblock-rust's MIME type for dependency-only functions.
HELPERS = [
    ("driftSafeSelf.fn", """
function driftSafeSelf() {
    if ( window.__drift_ss ) { return window.__drift_ss; }
    const ss = {
        Object_defineProperty: Object.defineProperty.bind(Object),
        Object_getOwnPropertyDescriptor: Object.getOwnPropertyDescriptor.bind(Object),
        Error,
        Function_toString: Function.prototype.toString,
        JSON_parse: JSON.parse.bind(JSON),
        JSON_stringify: JSON.stringify.bind(JSON),
        RegExp,
        String_split: String.prototype.split,
        XMLHttpRequest,
        addEventListener: window.addEventListener.bind(window),
        fetch: window.fetch,
        setTimeout: window.setTimeout.bind(window),
        uboLog(...args) { if ( args.length !== 0 ) { console.info('[drift]', ...args); } },
    };
    try { window.__drift_ss = ss; } catch ( _ ) { }
    return ss;
}
"""),
    # uBO's argument grammar: a bare string is a literal match, `/re/flags` is
    # a regex, and a leading `!` negates. Shared by every scriptlet that takes
    # a "needle"-style argument, so the semantics stay identical across them.
    ("driftPatternToRegex.fn", """
function driftPatternToRegex(pattern, flags, verbatim) {
    if ( pattern === '' ) { return { re: /^/, void: !verbatim }; }
    const match = /^\\/(.+)\\/([gimsuy]*)$/.exec(pattern);
    if ( match !== null ) {
        try { return { re: new RegExp(match[1], flags !== undefined ? flags : match[2]) }; }
        catch ( _ ) { return { re: /^/, void: true }; }
    }
    const escaped = pattern.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&');
    try { return { re: new RegExp(escaped, flags) }; }
    catch ( _ ) { return { re: /^/, void: true }; }
}
"""),
    # Shared by every `json-prune*` variant: the path grammar and the needle
    # guard are identical across them, only the transport differs (JSON.parse,
    # fetch, XHR). Returns `null` when the filter specifies nothing to prune,
    # so callers can bail out before installing any proxy at all.
    ("driftJsonPrune.fn", """
function driftJsonPrune(rawPrunePaths, rawNeedlePaths) {
    const prunePaths = String(rawPrunePaths || '').split(/\\s+/).filter(s => s !== '');
    const needlePaths = String(rawNeedlePaths || '').split(/\\s+/).filter(s => s !== '');
    if ( prunePaths.length === 0 ) { return null; }
    const resolve = function(root, path) {
        let owner = root;
        const chain = path.split('.');
        for ( let i = 0; i < chain.length - 1; i++ ) {
            if ( owner instanceof Object === false ) { return; }
            owner = owner[chain[i]];
        }
        if ( owner instanceof Object === false ) { return; }
        return { owner, prop: chain[chain.length - 1] };
    };
    return function(root) {
        if ( root instanceof Object === false ) { return root; }
        // The needle paths are a guard: prune only when the object really is
        // the one the filter meant, so a generically-named property on an
        // unrelated response is left alone.
        for ( const path of needlePaths ) {
            const hit = resolve(root, path);
            if ( hit === undefined || hit.owner[hit.prop] === undefined ) { return root; }
        }
        for ( const path of prunePaths ) {
            const hit = resolve(root, path);
            if ( hit !== undefined ) { delete hit.owner[hit.prop]; }
        }
        return root;
    };
}
"""),
    # `set-constant` and friends all need to walk a dotted property path and
    # install a trap on the final hop, even when an intermediate object does
    # not exist yet. Factored out because getting this wrong (defining on a
    # missing parent, or clobbering a real value) is the main way these
    # scriptlets break pages rather than fix them.
    ("driftDefineAt.fn", """
function driftDefineAt(owner, chain, install) {
    const pos = chain.indexOf('.');
    if ( pos === -1 ) { install(owner, chain); return; }
    const head = chain.slice(0, pos);
    const rest = chain.slice(pos + 1);
    let value = owner[head];
    if ( value instanceof Object || (typeof value === 'object' && value !== null) ) {
        driftDefineAt(value, rest, install);
        return;
    }
    // Intermediate hop does not exist yet: trap its creation and recurse once
    // the page assigns it, so a lazily-built namespace is still covered.
    const ss = driftSafeSelf();
    const desc = ss.Object_getOwnPropertyDescriptor(owner, head);
    if ( desc && desc.set !== undefined ) { return; }
    let stored = value;
    try {
        ss.Object_defineProperty(owner, head, {
            configurable: true,
            get() { return stored; },
            set(v) {
                stored = v;
                if ( v instanceof Object ) { driftDefineAt(v, rest, install); }
            },
        });
    } catch ( _ ) { }
}
"""),
]

SCRIPTLETS = [
    # ---------------------------------------------------------------- aborts
    ("abort-on-property-read.js", ["aopr"], ["driftSafeSelf.fn", "driftDefineAt.fn"], """
function abortOnPropertyRead(chain = '') {
    if ( typeof chain !== 'string' || chain === '' ) { return; }
    const ss = driftSafeSelf();
    const magic = String.fromCharCode(Date.now() % 26 + 97) +
        Math.floor(Math.random() * 982451653 + 982451653).toString(36);
    const abort = function() {
        throw new ReferenceError(magic);
    };
    driftDefineAt(window, chain, (owner, prop) => {
        try {
            ss.Object_defineProperty(owner, prop, {
                configurable: false,
                get: abort,
                set: function() { },
            });
        } catch ( _ ) { }
    });
    driftInstallErrorTrap(magic);
}
"""),
    ("abort-on-property-write.js", ["aopw"], ["driftSafeSelf.fn", "driftDefineAt.fn"], """
function abortOnPropertyWrite(chain = '') {
    if ( typeof chain !== 'string' || chain === '' ) { return; }
    const ss = driftSafeSelf();
    const magic = String.fromCharCode(Date.now() % 26 + 97) +
        Math.floor(Math.random() * 982451653 + 982451653).toString(36);
    driftDefineAt(window, chain, (owner, prop) => {
        let value = owner[prop];
        try {
            ss.Object_defineProperty(owner, prop, {
                configurable: false,
                get: function() { return value; },
                set: function() { throw new ReferenceError(magic); },
            });
        } catch ( _ ) { }
    });
    driftInstallErrorTrap(magic);
}
"""),
    # Swallows only the exception this scriptlet family throws, so a page's own
    # errors still reach the console. uBO does the same; without it the thrown
    # ReferenceError surfaces as noise on every abort.
    ("driftInstallErrorTrap.fn", [], ["driftSafeSelf.fn"], """
function driftInstallErrorTrap(magic) {
    const ss = driftSafeSelf();
    if ( window.__drift_traps === undefined ) {
        window.__drift_traps = new Set();
        ss.addEventListener('error', ev => {
            if ( ev.error instanceof Error && window.__drift_traps.has(ev.error.message) ) {
                ev.stopImmediatePropagation();
                ev.preventDefault();
            }
        }, true);
    }
    window.__drift_traps.add(magic);
}
"""),
    ("abort-current-script.js", ["acs", "abort-current-inline-script", "acis"],
     ["driftSafeSelf.fn", "driftDefineAt.fn", "driftPatternToRegex.fn"], """
function abortCurrentScript(chain = '', needle = '', context = '') {
    if ( typeof chain !== 'string' || chain === '' ) { return; }
    const ss = driftSafeSelf();
    const reNeedle = driftPatternToRegex(needle);
    const reContext = context !== '' ? driftPatternToRegex(context) : undefined;
    const magic = String.fromCharCode(Date.now() % 26 + 97) +
        Math.floor(Math.random() * 982451653 + 982451653).toString(36);
    const shouldAbort = function() {
        const script = document.currentScript;
        if ( script === null || script.tagName !== 'SCRIPT' ) { return false; }
        if ( reContext !== undefined ) {
            const src = script.src || '';
            if ( src === '' || reContext.void || !reContext.re.test(src) ) { return false; }
        } else if ( script.src !== '' ) {
            // Default (no context argument) is uBO's: inline scripts only.
            return false;
        }
        if ( reNeedle.void ) { return true; }
        return reNeedle.re.test(script.textContent || '');
    };
    driftDefineAt(window, chain, (owner, prop) => {
        const desc = ss.Object_getOwnPropertyDescriptor(owner, prop);
        // Preserve whatever the property already did — this scriptlet's job is
        // to abort the *offending* script, not to remove the property from
        // every other caller.
        let value = desc && desc.get === undefined ? owner[prop] : undefined;
        const getter = desc && desc.get;
        const setter = desc && desc.set;
        try {
            ss.Object_defineProperty(owner, prop, {
                configurable: true,
                get() {
                    if ( shouldAbort() ) { throw new ReferenceError(magic); }
                    return getter ? getter.call(owner) : value;
                },
                set(v) {
                    if ( shouldAbort() ) { throw new ReferenceError(magic); }
                    if ( setter ) { setter.call(owner, v); } else { value = v; }
                },
            });
        } catch ( _ ) { }
    });
    driftInstallErrorTrap(magic);
}
"""),
    # -------------------------------------------------------------- constants
    ("set-constant.js", ["set"], ["driftSafeSelf.fn", "driftDefineAt.fn"], """
function setConstant(chain = '', rawValue = '') {
    if ( typeof chain !== 'string' || chain === '' ) { return; }
    const ss = driftSafeSelf();
    let value;
    switch ( rawValue ) {
    case 'undefined': value = undefined; break;
    case 'false': value = false; break;
    case 'true': value = true; break;
    case 'null': value = null; break;
    case '': case 'emptyObj': value = {}; break;
    case 'emptyArr': value = []; break;
    case 'noopFunc': value = function() { }; break;
    case 'trueFunc': value = function() { return true; }; break;
    case 'falseFunc': value = function() { return false; }; break;
    case 'noopPromiseResolve': value = function() { return Promise.resolve({}); }; break;
    case 'noopPromiseReject': value = function() { return Promise.reject(); }; break;
    case "''": value = ''; break;
    case '-1': value = -1; break;
    default:
        if ( /^-?\\d+$/.test(rawValue) ) {
            value = parseInt(rawValue, 10);
            // uBO caps this: a filter asking for an absurd number is a typo,
            // and installing it would be worse than doing nothing.
            if ( isNaN(value) || Math.abs(value) > 0x7FFF ) { return; }
        } else if ( rawValue.startsWith('"') || rawValue.startsWith("'") ) {
            value = rawValue.slice(1, -1);
        } else {
            return;
        }
        break;
    }
    driftDefineAt(window, chain, (owner, prop) => {
        try {
            ss.Object_defineProperty(owner, prop, {
                configurable: false,
                get: function() { return value; },
                // Writable-but-ignored rather than throwing: a page assigning
                // over a forced constant should be a no-op, not an exception,
                // or the assignment itself becomes the breakage.
                set: function() { },
            });
        } catch ( _ ) { }
    });
}
"""),
    # -------------------------------------------------------------- timers
    ("no-setTimeout-if.js", ["nostif", "setTimeout-defuser"],
     ["driftSafeSelf.fn", "driftPatternToRegex.fn"], """
function noSetTimeoutIf(needle = '', delay = '') {
    let negate = needle.startsWith('!');
    if ( negate ) { needle = needle.slice(1); }
    const reNeedle = driftPatternToRegex(needle);
    const wantDelay = delay !== '' ? parseInt(delay, 10) : undefined;
    self.setTimeout = new Proxy(self.setTimeout, {
        apply(target, thisArg, args) {
            const [ fn, timer ] = args;
            const text = typeof fn === 'function' ? String(fn) : String(fn || '');
            let matched = reNeedle.void || reNeedle.re.test(text);
            if ( wantDelay !== undefined && !isNaN(wantDelay) ) {
                matched = matched && timer === wantDelay;
            }
            if ( matched !== negate ) {
                // Defuse rather than drop: callers that hold on to the
                // returned id (and later clearTimeout it) must still get one.
                args[0] = function() { };
            }
            return Reflect.apply(target, thisArg, args);
        },
    });
}
"""),
    ("no-setInterval-if.js", ["nosiif", "setInterval-defuser"],
     ["driftSafeSelf.fn", "driftPatternToRegex.fn"], """
function noSetIntervalIf(needle = '', delay = '') {
    let negate = needle.startsWith('!');
    if ( negate ) { needle = needle.slice(1); }
    const reNeedle = driftPatternToRegex(needle);
    const wantDelay = delay !== '' ? parseInt(delay, 10) : undefined;
    self.setInterval = new Proxy(self.setInterval, {
        apply(target, thisArg, args) {
            const [ fn, timer ] = args;
            const text = typeof fn === 'function' ? String(fn) : String(fn || '');
            let matched = reNeedle.void || reNeedle.re.test(text);
            if ( wantDelay !== undefined && !isNaN(wantDelay) ) {
                matched = matched && timer === wantDelay;
            }
            if ( matched !== negate ) { args[0] = function() { }; }
            return Reflect.apply(target, thisArg, args);
        },
    });
}
"""),
    # `nano-sib` / `nano-stb` are the spellings the lists overwhelmingly use
    # (103 rules across the set we ship, versus a handful for the long names).
    ("adjust-setInterval.js", ["nano-setInterval-booster", "nanosib", "nano-sib"],
     ["driftPatternToRegex.fn"], """
function adjustSetInterval(needle = '', oldDelay = '', newDelay = '') {
    const reNeedle = driftPatternToRegex(needle);
    const target = oldDelay === '' ? 1000 : parseInt(oldDelay, 10);
    let factor = newDelay === '' ? 0.05 : parseFloat(newDelay);
    if ( isNaN(factor) || factor < 0.001 ) { factor = 0.05; }
    if ( factor > 50 ) { factor = 50; }
    self.setInterval = new Proxy(self.setInterval, {
        apply(fn, thisArg, args) {
            const [ cb, timer ] = args;
            const text = typeof cb === 'function' ? String(cb) : String(cb || '');
            if ( (reNeedle.void || reNeedle.re.test(text)) && timer === target ) {
                args[1] = timer * factor;
            }
            return Reflect.apply(fn, thisArg, args);
        },
    });
}
"""),
    ("adjust-setTimeout.js", ["nano-setTimeout-booster", "nanostb", "nano-stb"],
     ["driftPatternToRegex.fn"], """
function adjustSetTimeout(needle = '', oldDelay = '', newDelay = '') {
    const reNeedle = driftPatternToRegex(needle);
    const target = oldDelay === '' ? 1000 : parseInt(oldDelay, 10);
    let factor = newDelay === '' ? 0.05 : parseFloat(newDelay);
    if ( isNaN(factor) || factor < 0.001 ) { factor = 0.05; }
    if ( factor > 50 ) { factor = 50; }
    self.setTimeout = new Proxy(self.setTimeout, {
        apply(fn, thisArg, args) {
            const [ cb, timer ] = args;
            const text = typeof cb === 'function' ? String(cb) : String(cb || '');
            if ( (reNeedle.void || reNeedle.re.test(text)) && timer === target ) {
                args[1] = timer * factor;
            }
            return Reflect.apply(fn, thisArg, args);
        },
    });
}
"""),
    # ---------------------------------------------------------------- popups
    ("prevent-window-open.js", ["nowoif", "window.open-defuser"],
     ["driftSafeSelf.fn", "driftPatternToRegex.fn"], """
function preventWindowOpen(pattern = '', delay = '', decoy = '') {
    let negate = pattern.startsWith('!');
    if ( negate ) { pattern = pattern.slice(1); }
    const rePattern = driftPatternToRegex(pattern);
    const autoRemoveAfter = delay !== '' ? parseInt(delay, 10) : -1;
    self.open = new Proxy(self.open, {
        apply(target, thisArg, args) {
            const url = String(args[0] || '');
            const matched = rePattern.void || rePattern.re.test(url);
            if ( matched === negate ) { return Reflect.apply(target, thisArg, args); }
            // Return a decoy window object rather than null: a lot of
            // pop-under code dereferences the result immediately
            // (`w.focus()`, `w.document`), and returning null turns a blocked
            // popup into a thrown TypeError that breaks the rest of the page.
            if ( decoy === 'blank' || autoRemoveAfter >= 0 ) {
                const iframe = document.createElement('iframe');
                iframe.style.setProperty('display', 'none', 'important');
                iframe.style.setProperty('width', '0px', 'important');
                iframe.style.setProperty('height', '0px', 'important');
                (document.body || document.documentElement).appendChild(iframe);
                if ( autoRemoveAfter >= 0 ) {
                    setTimeout(() => iframe.remove(), autoRemoveAfter * 1000);
                }
                return iframe.contentWindow;
            }
            const noopFunc = function() { };
            return new Proxy({}, {
                get(_t, prop) {
                    if ( prop === 'closed' ) { return true; }
                    if ( prop === 'opener' ) { return self; }
                    if ( prop === 'document' ) { return document; }
                    return noopFunc;
                },
                set() { return true; },
            });
        },
    });
}
"""),
    ("disable-newtab-links.js", [], [], """
function disableNewtabLinks() {
    document.addEventListener('click', ev => {
        let target = ev.target;
        while ( target !== null ) {
            if ( target.localName === 'a' && target.hasAttribute('target') ) {
                ev.stopPropagation();
                ev.preventDefault();
                break;
            }
            target = target.parentElement;
        }
    }, true);
}
"""),
    ("window.name-defuser.js", [], [], """
function windowNameDefuser() {
    if ( window === window.top ) { window.name = ''; }
}
"""),
    # ---------------------------------------------------------------- network
    ("no-fetch-if.js", ["prevent-fetch"], ["driftSafeSelf.fn", "driftPatternToRegex.fn"], """
function noFetchIf(conditions = '', responseBody = '') {
    const ss = driftSafeSelf();
    if ( typeof ss.fetch !== 'function' ) { return; }
    const needles = [];
    for ( const condition of conditions.split(/\\s+/) ) {
        if ( condition === '' ) { continue; }
        const pos = condition.indexOf(':');
        let key, value;
        if ( pos !== -1 ) { key = condition.slice(0, pos); value = condition.slice(pos + 1); }
        else { key = 'url'; value = condition; }
        needles.push({ key, re: driftPatternToRegex(value) });
    }
    self.fetch = new Proxy(self.fetch, {
        apply(target, thisArg, args) {
            let details;
            try {
                const [ input, init ] = args;
                details = input instanceof Request
                    ? { url: input.url, method: input.method, body: undefined }
                    : { url: String(input), method: 'GET', body: undefined };
                if ( init instanceof Object ) {
                    if ( init.method ) { details.method = init.method; }
                    if ( init.body ) { details.body = String(init.body); }
                }
            } catch ( _ ) {
                return Reflect.apply(target, thisArg, args);
            }
            const matched = needles.length !== 0 && needles.every(needle => {
                const hay = details[needle.key];
                if ( hay === undefined ) { return false; }
                return needle.re.void || needle.re.test !== undefined
                    ? needle.re.re.test(String(hay))
                    : false;
            });
            if ( !matched ) { return Reflect.apply(target, thisArg, args); }
            let body = '';
            if ( responseBody === 'emptyObj' ) { body = '{}'; }
            else if ( responseBody === 'emptyArr' ) { body = '[]'; }
            return Promise.resolve(new Response(body, {
                status: 200,
                statusText: 'OK',
                headers: { 'Content-Length': String(body.length) },
            }));
        },
    });
}
"""),
    ("no-xhr-if.js", ["prevent-xhr"], ["driftSafeSelf.fn", "driftPatternToRegex.fn"], """
function noXhrIf(conditions = '', directive = '') {
    const ss = driftSafeSelf();
    const needles = [];
    for ( const condition of conditions.split(/\\s+/) ) {
        if ( condition === '' ) { continue; }
        const pos = condition.indexOf(':');
        let key, value;
        if ( pos !== -1 ) { key = condition.slice(0, pos); value = condition.slice(pos + 1); }
        else { key = 'url'; value = condition; }
        needles.push({ key, re: driftPatternToRegex(value) });
    }
    if ( needles.length === 0 ) { return; }
    self.XMLHttpRequest = class extends ss.XMLHttpRequest {
        open(method, url, ...rest) {
            this.__drift_details = { method: String(method), url: String(url) };
            return super.open(method, url, ...rest);
        }
        send(...args) {
            const details = this.__drift_details;
            const matched = details !== undefined && needles.every(needle => {
                const hay = details[needle.key];
                return hay !== undefined && (needle.re.void || needle.re.re.test(String(hay)));
            });
            if ( !matched ) { return super.send(...args); }
            // Synthesize a successful-but-empty response instead of letting the
            // request go out. Fields are defined on the instance because the
            // inherited ones are accessor-only and would otherwise stay at
            // their pre-send values.
            Object.defineProperties(this, {
                readyState: { value: 4 },
                response: { value: directive === 'emptyObj' ? '{}' : '' },
                responseText: { value: directive === 'emptyObj' ? '{}' : '' },
                responseURL: { value: details.url },
                status: { value: 200 },
                statusText: { value: 'OK' },
            });
            this.dispatchEvent(new Event('readystatechange'));
            this.dispatchEvent(new Event('load'));
            this.dispatchEvent(new Event('loadend'));
        }
    };
}
"""),
    ("nowebrtc.js", [], ["driftSafeSelf.fn"], """
function nowebrtc() {
    const ss = driftSafeSelf();
    const rtc = self.RTCPeerConnection || self.webkitRTCPeerConnection;
    if ( rtc === undefined ) { return; }
    const noop = function() { };
    const Fake = function(cfg) {
        ss.uboLog('Document tried to create an RTCPeerConnection');
        this.createDataChannel = () => ({ close: noop, send: noop });
        this.close = noop;
        this.createOffer = () => Promise.reject();
        this.setRemoteDescription = noop;
        this.addIceCandidate = () => Promise.resolve();
        void cfg;
    };
    Fake.prototype = { close: noop, createDataChannel: noop, createOffer: noop,
                       setRemoteDescription: noop, toString: () => '[object RTCPeerConnection]' };
    if ( self.RTCPeerConnection ) { self.RTCPeerConnection = Fake; }
    if ( self.webkitRTCPeerConnection ) { self.webkitRTCPeerConnection = Fake; }
}
"""),
    ("noeval-if.js", ["prevent-eval-if"], ["driftSafeSelf.fn", "driftPatternToRegex.fn"], """
function noEvalIf(needle = '') {
    const reNeedle = driftPatternToRegex(needle);
    self.eval = new Proxy(self.eval, {
        apply(target, thisArg, args) {
            const src = String(args[0] || '');
            if ( !reNeedle.void && reNeedle.re.test(src) ) { return; }
            return Reflect.apply(target, thisArg, args);
        },
    });
}
"""),
    # ---------------------------------------------------------------- DOM
    ("remove-attr.js", ["ra"], [], """
function removeAttr(tokens = '', selector = '', behavior = '') {
    if ( tokens === '' ) { return; }
    const attrs = tokens.split(/\\s*\\|\\s*/).filter(s => s !== '');
    if ( selector === '' ) { selector = '[' + attrs.join('],[') + ']'; }
    const behaviors = behavior.split(/\\s+/);
    const stay = behaviors.includes('stay');
    const apply = function() {
        let nodes;
        try { nodes = document.querySelectorAll(selector); }
        catch ( _ ) { return false; }
        for ( const node of nodes ) {
            for ( const attr of attrs ) { node.removeAttribute(attr); }
        }
        return true;
    };
    const start = function() {
        if ( apply() === false ) { return; }
        if ( !stay ) { return; }
        // `stay` keeps stripping as the page re-adds the attribute; without
        // the observer a framework re-render simply undoes the scriptlet.
        new MutationObserver(apply).observe(document.documentElement,
            { subtree: true, childList: true, attributes: true, attributeFilter: attrs });
    };
    if ( document.readyState === 'loading' ) {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else { start(); }
}
"""),
    ("remove-class.js", ["rc"], [], """
function removeClass(tokens = '', selector = '', behavior = '') {
    if ( tokens === '' ) { return; }
    const classes = tokens.split(/\\s*\\|\\s*/).filter(s => s !== '');
    if ( selector === '' ) { selector = '.' + classes.join(',.'); }
    const stay = behavior.split(/\\s+/).includes('stay');
    const apply = function() {
        let nodes;
        try { nodes = document.querySelectorAll(selector); }
        catch ( _ ) { return false; }
        for ( const node of nodes ) { node.classList.remove(...classes); }
        return true;
    };
    const start = function() {
        if ( apply() === false ) { return; }
        if ( !stay ) { return; }
        new MutationObserver(apply).observe(document.documentElement,
            { subtree: true, childList: true, attributes: true, attributeFilter: [ 'class' ] });
    };
    if ( document.readyState === 'loading' ) {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else { start(); }
}
"""),
    ("remove-node-text.js", ["rmnt"], ["driftPatternToRegex.fn"], """
function removeNodeText(tagName = '', pattern = '') {
    if ( tagName === '' ) { return; }
    const reTag = driftPatternToRegex(tagName);
    const rePattern = driftPatternToRegex(pattern);
    const walk = function(root) {
        if ( !(root instanceof Element) ) { return; }
        const nodes = root.querySelectorAll('*');
        for ( const node of nodes ) {
            if ( !reTag.re.test(node.localName) ) { continue; }
            if ( !rePattern.void && !rePattern.re.test(node.textContent || '') ) { continue; }
            node.remove();
        }
    };
    walk(document.documentElement);
    new MutationObserver(mutations => {
        for ( const m of mutations ) {
            for ( const node of m.addedNodes ) { walk(node); }
        }
    }).observe(document.documentElement, { subtree: true, childList: true });
}
"""),
    ("json-prune.js", [], ["driftJsonPrune.fn"], """
function jsonPrune(rawPrunePaths = '', rawNeedlePaths = '') {
    const prune = driftJsonPrune(rawPrunePaths, rawNeedlePaths);
    if ( prune === null ) { return; }
    JSON.parse = new Proxy(JSON.parse, {
        apply(target, thisArg, args) { return prune(Reflect.apply(target, thisArg, args)); },
    });
    if ( typeof Response === 'function' ) {
        Response.prototype.json = new Proxy(Response.prototype.json, {
            apply(target, thisArg, args) {
                return Reflect.apply(target, thisArg, args).then(prune);
            },
        });
    }
}
"""),
    ("set-cookie.js", [], [], """
function setCookie(name = '', value = '', path = '/') {
    if ( name === '' ) { return; }
    const validValues = new Set([ 'ok', 'accept', 'accepted', 'notaccepted', 'reject',
        'rejected', 'allow', 'deny', 'allowed', 'denied', 'true', 'false', 'yes', 'no',
        '1', '0', 'on', 'off', 'consent', 'dismiss', 'null', 'undefined', 'necessary' ]);
    // Constrained on purpose: this scriptlet exists to pre-answer consent
    // dialogs, not to let a filter list write arbitrary cookies into a site.
    if ( !validValues.has(value.toLowerCase()) ) { return; }
    const expires = new Date(Date.now() + 31536000000).toUTCString();
    try {
        document.cookie = encodeURIComponent(name) + '=' + encodeURIComponent(value) +
            '; expires=' + expires + '; path=' + (path === '' ? '/' : path);
    } catch ( _ ) { }
}
"""),
    ("set-local-storage-item.js", [], [], """
function setLocalStorageItem(key = '', value = '') {
    if ( key === '' ) { return; }
    const allowed = new Set([ 'undefined', 'null', 'false', 'true', 'yes', 'no',
        'on', 'off', '', '{}', '[]', '""', '0', '1', '$remove$' ]);
    if ( !allowed.has(value) ) { return; }
    try {
        if ( value === '$remove$' ) { localStorage.removeItem(key); }
        else { localStorage.setItem(key, value); }
    } catch ( _ ) { }
}
"""),
    ("set-session-storage-item.js", [], [], """
function setSessionStorageItem(key = '', value = '') {
    if ( key === '' ) { return; }
    const allowed = new Set([ 'undefined', 'null', 'false', 'true', 'yes', 'no',
        'on', 'off', '', '{}', '[]', '""', '0', '1', '$remove$' ]);
    if ( !allowed.has(value) ) { return; }
    try {
        if ( value === '$remove$' ) { sessionStorage.removeItem(key); }
        else { sessionStorage.setItem(key, value); }
    } catch ( _ ) { }
}
"""),
    # ------------------------------------------------------------ listeners
    # By a wide margin the most-referenced scriptlet in the lists we ship
    # (211 rules): anti-adblock and paywall scripts hang their detection off
    # DOMContentLoaded/load/scroll handlers, and defusing the registration is
    # what stops them.
    ("addEventListener-defuser.js", ["aeld"], ["driftPatternToRegex.fn"], """
function addEventListenerDefuser(type = '', pattern = '') {
    const reType = driftPatternToRegex(type);
    const rePattern = driftPatternToRegex(pattern);
    const shouldPrevent = function(evType, handler) {
        // An empty argument means "match anything" for that half, which is
        // how the lists use the one-argument form.
        if ( !reType.void && !reType.re.test(String(evType)) ) { return false; }
        if ( pattern === '' ) { return true; }
        let text = '';
        try { text = String(handler); } catch ( _ ) { return false; }
        return !rePattern.void && rePattern.re.test(text);
    };
    const proxy = new Proxy(EventTarget.prototype.addEventListener, {
        apply(target, thisArg, args) {
            if ( shouldPrevent(args[0], args[1]) ) { return; }
            return Reflect.apply(target, thisArg, args);
        },
    });
    EventTarget.prototype.addEventListener = proxy;
}
"""),
    # ---------------------------------------------------------------- links
    ("href-sanitizer.js", [], [], """
function hrefSanitizer(selector = '', source = 'text') {
    if ( selector === '' ) { return; }
    const extract = function(anchor) {
        if ( source === 'text' ) { return (anchor.textContent || '').trim(); }
        if ( source.startsWith('?') ) {
            // `?param` — the real destination is a query parameter of the
            // interstitial/tracking URL the page put in href.
            try {
                const url = new URL(anchor.href, location.href);
                return url.searchParams.get(source.slice(1)) || '';
            } catch ( _ ) { return ''; }
        }
        if ( source.startsWith('[') && source.endsWith(']') ) {
            return anchor.getAttribute(source.slice(1, -1)) || '';
        }
        return '';
    };
    const sanitize = function(anchor) {
        const candidate = extract(anchor);
        if ( candidate === '' ) { return; }
        let target;
        try { target = new URL(candidate, location.href); } catch ( _ ) { return; }
        // Only ever rewrite to an http(s) destination — without this a
        // `javascript:` or `data:` value lifted out of page text would be
        // installed as a clickable link, which is worse than the tracker.
        if ( target.protocol !== 'https:' && target.protocol !== 'http:' ) { return; }
        anchor.setAttribute('href', target.href);
    };
    const apply = function() {
        let anchors;
        try { anchors = document.querySelectorAll(selector); }
        catch ( _ ) { return false; }
        for ( const anchor of anchors ) {
            if ( anchor.localName === 'a' ) { sanitize(anchor); }
        }
        return true;
    };
    const start = function() {
        if ( apply() === false ) { return; }
        new MutationObserver(apply).observe(document.documentElement,
            { subtree: true, childList: true });
    };
    if ( document.readyState === 'loading' ) {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else { start(); }
}
"""),
    # -------------------------------------------------------------- cookies
    ("remove-cookie.js", ["cookie-remover"], ["driftPatternToRegex.fn"], """
function removeCookie(pattern = '') {
    if ( pattern === '' ) { return; }
    const reName = driftPatternToRegex(pattern);
    // Deleting on the exact host alone is not enough: these cookies are
    // usually set on a parent domain, and a delete scoped to the full host
    // silently does nothing.
    const domains = function() {
        const parts = document.location.hostname.split('.');
        const out = [ '' ];
        for ( let i = parts.length - 2; i >= 0; i-- ) {
            out.push('; domain=.' + parts.slice(i).join('.'));
        }
        return out;
    };
    const remove = function() {
        const suffixes = domains();
        for ( const cookie of document.cookie.split(';') ) {
            const eq = cookie.indexOf('=');
            const name = (eq === -1 ? cookie : cookie.slice(0, eq)).trim();
            if ( name === '' || (!reName.void && !reName.re.test(name)) ) { continue; }
            for ( const suffix of suffixes ) {
                try {
                    document.cookie = encodeURIComponent(name) +
                        '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + suffix;
                } catch ( _ ) { }
            }
        }
    };
    remove();
    window.addEventListener('beforeunload', remove);
}
"""),
    # ---------------------------------------------------------------- stack
    ("abort-on-stack-trace.js", ["aost"],
     ["driftSafeSelf.fn", "driftDefineAt.fn", "driftPatternToRegex.fn"], """
function abortOnStackTrace(chain = '', needle = '') {
    if ( typeof chain !== 'string' || chain === '' ) { return; }
    const ss = driftSafeSelf();
    const reNeedle = driftPatternToRegex(needle);
    const magic = String.fromCharCode(Date.now() % 26 + 97) +
        Math.floor(Math.random() * 982451653 + 982451653).toString(36);
    // The distinguishing feature of this scriptlet: the decision is made from
    // *who is calling*, not from what the property is. That is what lets it
    // block a detector reading a perfectly ordinary property while leaving
    // the page's own reads of it working.
    const callerMatches = function() {
        if ( reNeedle.void ) { return true; }
        let stack = '';
        try { stack = new ss.Error().stack || ''; } catch ( _ ) { return false; }
        // Drop the frames belonging to this scriptlet itself, or a needle
        // matching our own filename would fire on every access.
        const frames = stack.split('\\n').slice(3).join('\\n');
        return reNeedle.re.test(frames);
    };
    driftDefineAt(window, chain, (owner, prop) => {
        const desc = ss.Object_getOwnPropertyDescriptor(owner, prop);
        let value = desc && desc.get === undefined ? owner[prop] : undefined;
        const getter = desc && desc.get;
        const setter = desc && desc.set;
        try {
            ss.Object_defineProperty(owner, prop, {
                configurable: true,
                get() {
                    if ( callerMatches() ) { throw new ReferenceError(magic); }
                    return getter ? getter.call(owner) : value;
                },
                set(v) {
                    if ( setter ) { setter.call(owner, v); } else { value = v; }
                },
            });
        } catch ( _ ) { }
    });
    driftInstallErrorTrap(magic);
}
"""),
    # ------------------------------------------------------------- DOM text
    ("replace-node-text.js", ["rpnt"], ["driftPatternToRegex.fn"], """
function replaceNodeText(tagName = '', pattern = '', replacement = '') {
    if ( tagName === '' ) { return; }
    const reTag = driftPatternToRegex(tagName);
    const rePattern = driftPatternToRegex(pattern, 'g');
    const rewrite = function(node) {
        if ( !(node instanceof Element) ) { return; }
        if ( !reTag.re.test(node.localName) ) { return; }
        const before = node.textContent || '';
        if ( rePattern.void ) { return; }
        const after = before.replace(rePattern.re, replacement);
        if ( after !== before ) { node.textContent = after; }
    };
    const walk = function(root) {
        if ( !(root instanceof Element) ) { return; }
        rewrite(root);
        for ( const node of root.querySelectorAll('*') ) { rewrite(node); }
    };
    walk(document.documentElement);
    new MutationObserver(mutations => {
        for ( const m of mutations ) {
            for ( const node of m.addedNodes ) { walk(node); }
        }
    }).observe(document.documentElement, { subtree: true, childList: true });
}
"""),
    ("prevent-innerHTML.js", [], ["driftPatternToRegex.fn"], """
function preventInnerHTML(pattern = '') {
    const rePattern = driftPatternToRegex(pattern);
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    if ( desc === undefined || desc.set === undefined ) { return; }
    try {
        Object.defineProperty(Element.prototype, 'innerHTML', {
            configurable: true,
            get() { return desc.get.call(this); },
            set(value) {
                if ( !rePattern.void && rePattern.re.test(String(value)) ) { return; }
                return desc.set.call(this, value);
            },
        });
    } catch ( _ ) { }
}
"""),
    # ------------------------------------------------------------ animation
    ("no-requestAnimationFrame-if.js", ["norafif"], ["driftPatternToRegex.fn"], """
function noRequestAnimationFrameIf(needle = '') {
    let negate = needle.startsWith('!');
    if ( negate ) { needle = needle.slice(1); }
    const reNeedle = driftPatternToRegex(needle);
    self.requestAnimationFrame = new Proxy(self.requestAnimationFrame, {
        apply(target, thisArg, args) {
            const text = typeof args[0] === 'function' ? String(args[0]) : '';
            const matched = reNeedle.void || reNeedle.re.test(text);
            if ( matched !== negate ) { args[0] = function() { }; }
            return Reflect.apply(target, thisArg, args);
        },
    });
}
"""),
    # --------------------------------------------------------------- reload
    ("refresh-defuser.js", [], [], """
function refreshDefuser(delay = '') {
    const wanted = delay === '' ? undefined : parseFloat(delay);
    const defuse = function() {
        for ( const meta of document.querySelectorAll('meta[http-equiv="refresh" i]') ) {
            const content = meta.getAttribute('content') || '';
            const seconds = parseFloat(content);
            if ( wanted !== undefined && !isNaN(wanted) && seconds !== wanted ) { continue; }
            meta.remove();
        }
    };
    defuse();
    if ( document.readyState === 'loading' ) {
        document.addEventListener('DOMContentLoaded', defuse, { once: true });
    }
}
"""),
    # ----------------------------------------------------------- attributes
    ("set-attr.js", [], [], """
function setAttr(selector = '', attr = '', value = '') {
    if ( selector === '' || attr === '' ) { return; }
    // Constrained to inert values, the same way `set-cookie` is: a filter
    // list must not be able to set `src`, `href`, or an event handler to
    // arbitrary content through this.
    const allowed = new Set([ '', 'false', 'true', '0', '1', 'null', 'undefined',
        'noopFunc', 'emptyObj' ]);
    if ( !allowed.has(value) && !/^\\d+$/.test(value) ) { return; }
    if ( /^on/i.test(attr) || /^(src|href|action|formaction|data)$/i.test(attr) ) { return; }
    const apply = function() {
        let nodes;
        try { nodes = document.querySelectorAll(selector); }
        catch ( _ ) { return false; }
        for ( const node of nodes ) {
            try { node.setAttribute(attr, value); } catch ( _ ) { }
        }
        return true;
    };
    const start = function() {
        if ( apply() === false ) { return; }
        new MutationObserver(apply).observe(document.documentElement,
            { subtree: true, childList: true });
    };
    if ( document.readyState === 'loading' ) {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else { start(); }
}
"""),
    # ------------------------------------------------------- JSON responses
    # `json-prune` proxies JSON.parse, which misses responses the page reads
    # through `Response.json()` or `XMLHttpRequest.responseText`. These two
    # cover those paths, which is where ad payloads increasingly arrive.
    ("json-prune-fetch-response.js", [], ["driftJsonPrune.fn"], """
function jsonPruneFetchResponse(rawPrunePaths = '', rawNeedlePaths = '') {
    if ( typeof self.fetch !== 'function' ) { return; }
    const prune = driftJsonPrune(rawPrunePaths, rawNeedlePaths);
    if ( prune === null ) { return; }
    self.fetch = new Proxy(self.fetch, {
        apply(target, thisArg, args) {
            return Reflect.apply(target, thisArg, args).then(response => {
                const clone = response.clone();
                return clone.text().then(text => {
                    let parsed;
                    try { parsed = JSON.parse(text); }
                    catch ( _ ) { return response; }
                    const body = JSON.stringify(prune(parsed));
                    return new Response(body, {
                        status: response.status,
                        statusText: response.statusText,
                        headers: response.headers,
                    });
                }).catch(() => response);
            });
        },
    });
}
"""),
    # ------------------------------------------------------------- trusted
    # Everything below requires TRUSTED_LIST_PERMISSION (see
    # `engine::TRUSTED_LIST_PERMISSION`) and is marked with `permission: 1` by
    # the merge step, keyed off the `trusted-` name prefix. These can write
    # cookies, inject HTML and rewrite network responses, so a filter from a
    # list we do not vet cannot reach them at all.
    ("trusted-set-cookie.js", [], [], """
function trustedSetCookie(name = '', value = '', offsetExpiresSec = '', path = '/') {
    if ( name === '' ) { return; }
    // Unlike the untrusted `set-cookie`, the value is arbitrary — that is
    // precisely the capability the trust level is gating.
    let expires = '';
    if ( offsetExpiresSec === '1day' ) {
        expires = new Date(Date.now() + 86400000).toUTCString();
    } else if ( offsetExpiresSec === '1year' ) {
        expires = new Date(Date.now() + 31536000000).toUTCString();
    } else if ( /^-?\\d+$/.test(offsetExpiresSec) ) {
        expires = new Date(Date.now() + parseInt(offsetExpiresSec, 10) * 1000).toUTCString();
    }
    let cookie = encodeURIComponent(name) + '=' + encodeURIComponent(value) +
        '; path=' + (path === '' ? '/' : path);
    if ( expires !== '' ) { cookie += '; expires=' + expires; }
    try { document.cookie = cookie; } catch ( _ ) { }
}
"""),
    ("trusted-set-local-storage-item.js", [], [], """
function trustedSetLocalStorageItem(key = '', value = '') {
    if ( key === '' ) { return; }
    try {
        if ( value === '$remove$' ) { localStorage.removeItem(key); }
        else { localStorage.setItem(key, value); }
    } catch ( _ ) { }
}
"""),
    ("trusted-set-attr.js", [], [], """
function trustedSetAttr(selector = '', attr = '', value = '') {
    if ( selector === '' || attr === '' ) { return; }
    const apply = function() {
        let nodes;
        try { nodes = document.querySelectorAll(selector); }
        catch ( _ ) { return false; }
        for ( const node of nodes ) {
            try { node.setAttribute(attr, value); } catch ( _ ) { }
        }
        return true;
    };
    const start = function() {
        if ( apply() === false ) { return; }
        new MutationObserver(apply).observe(document.documentElement,
            { subtree: true, childList: true });
    };
    if ( document.readyState === 'loading' ) {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else { start(); }
}
"""),
    ("trusted-set.js", [], ["driftSafeSelf.fn", "driftDefineAt.fn"], """
function trustedSet(chain = '', rawValue = '') {
    if ( chain === '' ) { return; }
    const ss = driftSafeSelf();
    // Same shape as `set-constant`, minus the allowlist of permitted values:
    // a trusted list may install any JSON value it likes.
    let value;
    switch ( rawValue ) {
    case 'undefined': value = undefined; break;
    case 'noopFunc': value = function() { }; break;
    case 'trueFunc': value = function() { return true; }; break;
    case 'falseFunc': value = function() { return false; }; break;
    default:
        try { value = JSON.parse(rawValue); }
        catch ( _ ) { value = rawValue; }
        break;
    }
    driftDefineAt(window, chain, (owner, prop) => {
        try {
            ss.Object_defineProperty(owner, prop, {
                configurable: false,
                get: function() { return value; },
                set: function() { },
            });
        } catch ( _ ) { }
    });
}
"""),
    ("trusted-replace-node-text.js", ["trusted-rpnt"], ["driftPatternToRegex.fn"], """
function trustedReplaceNodeText(tagName = '', pattern = '', replacement = '') {
    if ( tagName === '' ) { return; }
    const reTag = driftPatternToRegex(tagName);
    const rePattern = driftPatternToRegex(pattern, 'g');
    if ( rePattern.void ) { return; }
    const rewrite = function(node) {
        if ( !(node instanceof Element) ) { return; }
        if ( !reTag.re.test(node.localName) ) { return; }
        const before = node.textContent || '';
        const after = before.replace(rePattern.re, replacement);
        if ( after !== before ) { node.textContent = after; }
    };
    const walk = function(root) {
        if ( !(root instanceof Element) ) { return; }
        rewrite(root);
        for ( const node of root.querySelectorAll('*') ) { rewrite(node); }
    };
    walk(document.documentElement);
    new MutationObserver(mutations => {
        for ( const m of mutations ) {
            for ( const node of m.addedNodes ) { walk(node); }
        }
    }).observe(document.documentElement, { subtree: true, childList: true });
}
"""),
    ("trusted-create-html.js", [], [], """
function trustedCreateHtml(selector = '', html = '', position = 'beforeend') {
    if ( selector === '' || html === '' ) { return; }
    const valid = new Set([ 'beforebegin', 'afterbegin', 'beforeend', 'afterend' ]);
    const where = valid.has(position) ? position : 'beforeend';
    const apply = function() {
        let hosts;
        try { hosts = document.querySelectorAll(selector); }
        catch ( _ ) { return; }
        for ( const host of hosts ) {
            // Marked so the observer below does not re-insert on every
            // mutation the insertion itself causes.
            if ( host.__driftHtmlInserted ) { continue; }
            host.__driftHtmlInserted = true;
            try { host.insertAdjacentHTML(where, html); } catch ( _ ) { }
        }
    };
    if ( document.readyState === 'loading' ) {
        document.addEventListener('DOMContentLoaded', apply, { once: true });
    } else { apply(); }
}
"""),
    ("trusted-replace-argument.js", [], ["driftSafeSelf.fn", "driftDefineAt.fn"], """
function trustedReplaceArgument(chain = '', index = '', value = '') {
    if ( chain === '' || index === '' ) { return; }
    const argIndex = parseInt(index, 10);
    if ( isNaN(argIndex) || argIndex < 0 ) { return; }
    let replacement;
    try { replacement = JSON.parse(value); } catch ( _ ) { replacement = value; }
    driftDefineAt(window, chain, (owner, prop) => {
        const original = owner[prop];
        if ( typeof original !== 'function' ) { return; }
        try {
            owner[prop] = new Proxy(original, {
                apply(target, thisArg, args) {
                    if ( argIndex < args.length ) { args[argIndex] = replacement; }
                    return Reflect.apply(target, thisArg, args);
                },
            });
        } catch ( _ ) { }
    });
}
"""),
    ("trusted-suppress-native-method.js", [], ["driftPatternToRegex.fn"], """
function trustedSuppressNativeMethod(chain = '', signature = '', how = 'abort') {
    if ( chain === '' ) { return; }
    const reSignature = signature === '' ? null : driftPatternToRegex(signature);
    const parts = chain.split('.');
    let owner = window;
    for ( let i = 0; i < parts.length - 1; i++ ) {
        if ( owner instanceof Object === false ) { return; }
        owner = owner[parts[i]];
    }
    if ( owner instanceof Object === false ) { return; }
    const prop = parts[parts.length - 1];
    const original = owner[prop];
    if ( typeof original !== 'function' ) { return; }
    try {
        owner[prop] = new Proxy(original, {
            apply(target, thisArg, args) {
                const matched = reSignature === null ||
                    (!reSignature.void && reSignature.re.test(args.map(String).join(' ')));
                if ( !matched ) { return Reflect.apply(target, thisArg, args); }
                if ( how === 'abort' ) { throw new ReferenceError(); }
                return undefined;
            },
        });
    } catch ( _ ) { }
}
"""),
    ("trusted-override-element-method.js", [], ["driftPatternToRegex.fn"], """
function trustedOverrideElementMethod(chain = '', selector = '') {
    // `chain` is of the form `HTMLElementName.methodName`, e.g.
    // `HTMLAnchorElement.prototype.click`.
    const parts = chain.split('.');
    if ( parts.length < 2 ) { return; }
    let owner = window;
    for ( let i = 0; i < parts.length - 1; i++ ) {
        if ( owner instanceof Object === false ) { return; }
        owner = owner[parts[i]];
    }
    if ( owner instanceof Object === false ) { return; }
    const prop = parts[parts.length - 1];
    const original = owner[prop];
    if ( typeof original !== 'function' ) { return; }
    try {
        owner[prop] = new Proxy(original, {
            apply(target, thisArg, args) {
                if ( selector !== '' ) {
                    try {
                        if ( thisArg instanceof Element && thisArg.matches(selector) ) {
                            return undefined;
                        }
                    } catch ( _ ) { }
                    return Reflect.apply(target, thisArg, args);
                }
                return undefined;
            },
        });
    } catch ( _ ) { }
}
"""),
    ("trusted-click-element.js", [], [], """
function trustedClickElement(selectors = '', _extra = '', delay = '') {
    if ( selectors === '' ) { return; }
    const list = selectors.split(/\\s*,\\s*/).filter(s => s !== '');
    const waitMs = /^\\d+$/.test(delay) ? parseInt(delay, 10) : 0;
    // Bounded: this exists to dismiss a consent dialog once, not to keep
    // clicking at the page forever.
    const deadline = Date.now() + 10000;
    const tick = function() {
        for ( const selector of list ) {
            let node;
            try { node = document.querySelector(selector); } catch ( _ ) { continue; }
            if ( node !== null ) {
                try { node.click(); } catch ( _ ) { }
                return;
            }
        }
        if ( Date.now() < deadline ) { setTimeout(tick, 250); }
    };
    setTimeout(tick, waitMs);
}
"""),
    ("trusted-prevent-dom-bypass.js", [], [], """
function trustedPreventDomBypass(selector = 'iframe', _extra = '') {
    // Anti-adblock scripts create a clean same-origin iframe purely to read an
    // untouched copy of the DOM APIs out of it, sidestepping every proxy the
    // other scriptlets installed on this window. This copies the current
    // window's (already-patched) globals into any such frame as it appears, so
    // the escape hatch leads back to the patched world.
    const patch = function(frame) {
        let win;
        try { win = frame.contentWindow; } catch ( _ ) { return; }
        if ( win === null || win === undefined ) { return; }
        for ( const prop of [ 'fetch', 'XMLHttpRequest', 'setTimeout', 'setInterval',
                              'requestAnimationFrame', 'eval', 'open' ] ) {
            try { win[prop] = window[prop]; } catch ( _ ) { }
        }
        try {
            win.EventTarget.prototype.addEventListener =
                window.EventTarget.prototype.addEventListener;
        } catch ( _ ) { }
    };
    const sweep = function() {
        let frames;
        try { frames = document.querySelectorAll(selector || 'iframe'); }
        catch ( _ ) { return; }
        for ( const frame of frames ) { patch(frame); }
    };
    sweep();
    new MutationObserver(sweep).observe(document.documentElement,
        { subtree: true, childList: true });
}
"""),
    ("trusted-replace-fetch-response.js", ["trusted-prevent-fetch"],
     ["driftPatternToRegex.fn"], """
function trustedReplaceFetchResponse(pattern = '', replacement = '', conditions = '') {
    if ( typeof self.fetch !== 'function' ) { return; }
    const rePattern = driftPatternToRegex(pattern, 'g');
    const reUrl = conditions === '' ? null : driftPatternToRegex(conditions);
    self.fetch = new Proxy(self.fetch, {
        apply(target, thisArg, args) {
            const url = args[0] instanceof Request ? args[0].url : String(args[0]);
            if ( reUrl !== null && (reUrl.void || !reUrl.re.test(url)) ) {
                return Reflect.apply(target, thisArg, args);
            }
            return Reflect.apply(target, thisArg, args).then(response => {
                return response.clone().text().then(text => {
                    const body = rePattern.void
                        ? text
                        : text.replace(rePattern.re, replacement);
                    if ( body === text ) { return response; }
                    return new Response(body, {
                        status: response.status,
                        statusText: response.statusText,
                        headers: response.headers,
                    });
                }).catch(() => response);
            });
        },
    });
}
"""),
    ("trusted-replace-xhr-response.js", [], ["driftSafeSelf.fn", "driftPatternToRegex.fn"], """
function trustedReplaceXhrResponse(pattern = '', replacement = '', conditions = '') {
    const ss = driftSafeSelf();
    const rePattern = driftPatternToRegex(pattern, 'g');
    const reUrl = conditions === '' ? null : driftPatternToRegex(conditions);
    if ( rePattern.void ) { return; }
    self.XMLHttpRequest = class extends ss.XMLHttpRequest {
        open(method, url, ...rest) {
            this.__driftUrl = String(url);
            return super.open(method, url, ...rest);
        }
        get responseText() {
            const raw = super.responseText;
            if ( typeof raw !== 'string' ) { return raw; }
            if ( reUrl !== null && !reUrl.re.test(this.__driftUrl || '') ) { return raw; }
            return raw.replace(rePattern.re, replacement);
        }
        get response() {
            const raw = super.response;
            if ( typeof raw !== 'string' ) { return raw; }
            if ( reUrl !== null && !reUrl.re.test(this.__driftUrl || '') ) { return raw; }
            return raw.replace(rePattern.re, replacement);
        }
    };
}
"""),
    ("trusted-replace-outbound-text.js", [], ["driftPatternToRegex.fn"], """
function trustedReplaceOutboundText(chain = '', pattern = '', replacement = '') {
    if ( chain === '' ) { return; }
    const rePattern = driftPatternToRegex(pattern, 'g');
    if ( rePattern.void ) { return; }
    const parts = chain.split('.');
    let owner = window;
    for ( let i = 0; i < parts.length - 1; i++ ) {
        if ( owner instanceof Object === false ) { return; }
        owner = owner[parts[i]];
    }
    if ( owner instanceof Object === false ) { return; }
    const prop = parts[parts.length - 1];
    const original = owner[prop];
    if ( typeof original !== 'function' ) { return; }
    try {
        owner[prop] = new Proxy(original, {
            apply(target, thisArg, args) {
                const result = Reflect.apply(target, thisArg, args);
                if ( typeof result !== 'string' ) { return result; }
                return result.replace(rePattern.re, replacement);
            },
        });
    } catch ( _ ) { }
}
"""),
    ("json-prune-xhr-response.js", [], ["driftSafeSelf.fn", "driftJsonPrune.fn"], """
function jsonPruneXhrResponse(rawPrunePaths = '', rawNeedlePaths = '') {
    const ss = driftSafeSelf();
    const prune = driftJsonPrune(rawPrunePaths, rawNeedlePaths);
    if ( prune === null ) { return; }
    self.XMLHttpRequest = class extends ss.XMLHttpRequest {
        get response() {
            const raw = super.response;
            if ( typeof raw !== 'string' && typeof raw !== 'object' ) { return raw; }
            try {
                const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                const pruned = prune(parsed);
                return typeof raw === 'string' ? JSON.stringify(pruned) : pruned;
            } catch ( _ ) { return raw; }
        }
        get responseText() {
            const raw = super.responseText;
            if ( typeof raw !== 'string' ) { return raw; }
            try { return JSON.stringify(prune(JSON.parse(raw))); }
            catch ( _ ) { return raw; }
        }
    };
}
"""),
]
