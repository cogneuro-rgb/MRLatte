// craco.config.js
const path = require("path");
require("dotenv").config();

// App version for the dashboard's version label, from package.json (the one
// place it's bumped). Set here because CRA only passes REACT_APP_* variables
// into the bundle, and it reads them after this config has loaded; src/ can't
// import package.json itself (CRA blocks imports from outside src/).
process.env.REACT_APP_VERSION = require("./package.json").version;

let webpackConfig = {
  eslint: {
    configure: {
      extends: ["plugin:react-hooks/recommended"],
      rules: {
        "react-hooks/rules-of-hooks": "error",
        "react-hooks/exhaustive-deps": "warn",
      },
    },
  },
  // Jest needs the same "@/..." alias webpack has below, or no module that
  // imports through it can be loaded in a test.
  jest: {
    configure: {
      moduleNameMapper: { "^@/(.*)$": "<rootDir>/src/$1" },
    },
  },
  webpack: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
    configure: (webpackConfig) => {

      // Add ignored patterns to reduce watched directories
        webpackConfig.watchOptions = {
          ...webpackConfig.watchOptions,
          ignored: [
            '**/node_modules/**',
            '**/.git/**',
            '**/build/**',
            '**/dist/**',
            '**/coverage/**',
            '**/public/**',
        ],
      };

      // Don't run source-map-loader over node_modules.
      //
      // CRA registers a pre-loader that reads every dependency's .js.map and
      // resolves the `sources` it lists. Some packages publish maps that point
      // at TypeScript they don't actually ship — nifti-reader-js (a niivue
      // dependency) has dist/*.js.map referencing ../src/*.ts while the
      // published tarball contains only dist/. source-map-loader then emits
      //   "Failed to parse source map ... ENOENT ... src/nifti.ts"
      // five times per build, including during `yarn dist:win:full`.
      //
      // Nothing is wrong with our code and there is no version of the dep that
      // fixes it, so stop asking third-party bundles for their original
      // sources. Our OWN sources are unaffected: this only widens the exclude
      // on the source-map-loader rule, and app code is not in node_modules.
      const rules = webpackConfig.module?.rules ?? [];
      for (const rule of rules) {
        const isSourceMapLoader =
          rule &&
          rule.enforce === "pre" &&
          typeof rule.loader === "string" &&
          rule.loader.includes("source-map-loader");
        if (!isSourceMapLoader) continue;
        const prev = rule.exclude;
        rule.exclude = Array.isArray(prev)
          ? [...prev, /node_modules/]
          : prev
            ? [prev, /node_modules/]
            : /node_modules/;
      }

      return webpackConfig;
    },
  },
};

webpackConfig.devServer = (devServerConfig) => {
  // package.json "proxy" pins the dev proxy to :8001, but /api calls go straight
  // to REACT_APP_BACKEND_URL. /atlases/* (template, atlas volumes, labels) are
  // relative and only reach the backend through this proxy, so point it at the
  // same backend — otherwise a backend on another port leaves the viewer stuck.
  const backend = process.env.REACT_APP_BACKEND_URL;
  if (backend && Array.isArray(devServerConfig.proxy)) {
    devServerConfig.proxy = devServerConfig.proxy.map((p) => ({ ...p, target: backend }));
  }

  return devServerConfig;
};

module.exports = webpackConfig;
