const full = require("../package.json").build;
module.exports = {
  ...full,
  extends: null,
  directories: { output: "release/reader" },
  artifactName: "Subaudi-Reader-${version}.${ext}",
  extraResources: full.extraResources.filter(({ to }) => to === "parser" || to === "third-party"),
};
