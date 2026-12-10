import Permissions from "@/constants/permissions.ts";
import General from "@/lib/general";
import Modals from "@/lib/modals";
import type { ExtensionType } from "@/types/extensions/extension.type.ts";

const emptyPermissions = [
  {
    "icon"       : "__kaede-do-not-render",
    "title"      : "None",
    "description": "This extensions does not have any static permissions.",
  },
];

export function confirmEnable(extension: ExtensionType): Promise<boolean> {
  if (extension.metadata.type === "unrestricted") {
    return Modals.confirm({
      "title"      : "Enabling the plugin",
      "description": `Do you really want to enable the '${extension.metadata.name}' plugin` +
        ` (ID: '${extension.id}')? Only enable if you trust the author of this plugin.` +
        " This plugin will be able to perform actions listed below" +
        " and cause irreversible harm to your device.",
      "icon": "i-lucide-circle-alert",
      "rows": [
        {
          "icon"       : "__kaede-do-not-render",
          "title"      : "Interact with your File System",
          "description": "This includes but is not limited to: reading your Minecraft accounts," +
            " deleting the system files, and changing the contents of any files.",
        },
        {
          "icon"       : "__kaede-do-not-render",
          "title"      : "Launch and install programs",
          "description": "The plugin may run shell commands (e.g., 'rm -rf /')," +
            " install harmful software, and open any program on your device.",
        },
        {
          "icon"       : "__kaede-do-not-render",
          "title"      : "Access the internet",
          "description": "Any URL is accessible for this plugin, meaning it can send there" +
            " important data from your device.",
        },
        {
          "icon"       : "__kaede-do-not-render",
          "title"      : "Other",
          "description": "It can modify Kaede user interface so that a regular launch button will" +
            " launch two programs (Minecraft and a malicious one) at the same time.",
        },
      ],
    });
  }
  const mappedRows = (extension.metadata?.permissions ?? []).map(currentPermission => {
    const displayData = Permissions.getPermissionDisplayData(currentPermission);

    return {
      "icon"       : displayData.icon,
      "title"      : General.capitalize(displayData.label),
      "description": `${displayData.description} (${displayData.permission})`,
    };
  });

  return Modals.confirm({
    "title"      : "Enabling the plugin",
    "description": `Do you really want to enable the '${extension.metadata.name}' plugin` +
      ` (ID: '${extension.id}')? This plugin will be able to perform actions listed below.`,
    "icon": "i-lucide-circle-alert",
    "rows": mappedRows.length > 0 ? mappedRows : emptyPermissions,
  });
}
