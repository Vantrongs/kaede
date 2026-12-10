import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";

Bun.plugin({
  "name": "vue-component-setup",
  setup(build) {
    build.onLoad({ "filter": /\.vue$/ }, async ({ path }) => {
      const { descriptor } = parse(await Bun.file(path).text(), { "filename": path });

      if (!descriptor.template) {
        return { "contents": compileScript(descriptor, { "id": path }).content, "loader": "ts" };
      }
      const script = compileScript(descriptor, { "id": path, "genDefaultAs": "component" });
      const template = compileTemplate({
        "id"             : path,
        "filename"       : path,
        "source"         : descriptor.template.content,
        "compilerOptions": { "bindingMetadata": script.bindings, "hoistStatic": false },
      });

      if (template.errors.length > 0) throw new Error(template.errors.join("\n"));

      return {
        "contents": [
          script.content, template.code, "component.render = render; export default component;",
        ].join("\n"),
        "loader": "ts",
      };
    });
  },
});
