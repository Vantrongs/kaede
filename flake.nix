{
  description = "Kaede";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
    rust-overlay.url = "github:oxalica/rust-overlay";
  };

  outputs = {
    self,
    nixpkgs,
    flake-utils,
    rust-overlay,
  }:
    flake-utils.lib.eachDefaultSystem (
      system: let
        pkgs = import nixpkgs {
          inherit system;
          overlays = [rust-overlay.overlays.default];
        };

        webDependencies = with pkgs; [
          webkitgtk_4_1
          glib
          gsettings-desktop-schemas
          dbus
          openssl_3
          cairo
          gdk-pixbuf
        ];

        nativeDependencies = with pkgs; [
          rust-bin.beta.latest.default
          nodejs
          bun
          cargo-tauri
          pkg-config
          curl
          cmake
          wrapGAppsHook3
          llvmPackages.libllvm
          llvmPackages.lld
          llvmPackages.clang
        ];
      in {
        devShell = pkgs.mkShell {
          nativeBuildInputs = nativeDependencies;
          buildInputs = webDependencies;

          shellHook = ''
            if [[ ! -v NODE_COMPILE_CACHE && ! -v NODE_DISABLE_COMPILE_CACHE ]]; then
              if [[ -n "''${XDG_RUNTIME_DIR:-}" && -d "$XDG_RUNTIME_DIR" && -w "$XDG_RUNTIME_DIR" && -x "$XDG_RUNTIME_DIR" ]]; then
                export NODE_COMPILE_CACHE="$XDG_RUNTIME_DIR/kaede-node-compile-cache"
              else
                export NODE_DISABLE_COMPILE_CACHE=1
              fi
            fi
            echo "🐢 Say hi to kaede nix devShell"
          '';
        };
      }
    );
}
