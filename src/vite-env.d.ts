/// <reference types="vite/client" />

// See `frameScripts` in vite.config.ts.
declare module "*?frame-script" {
  const url: string;
  export default url;
}

// Missing from TypeScript's DOM lib; supported by WebView2, WebKit and Firefox.
interface FocusOptions {
  focusVisible?: boolean;
}
