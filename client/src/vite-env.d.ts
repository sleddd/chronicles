/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  /** 'app' in the build for Smith, the native app (vite build --mode app); undefined on the web */
  readonly VITE_TARGET?: 'app';
}
