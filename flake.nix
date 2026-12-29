{
  inputs = {
    nixpkgs.follows = "pi/nixpkgs";
    pi.url = "github:earendil-works/pi/v1.12.0";
    rex.url = "https://pkgs.superlogical.com/rex/nix/stable.tar.gz";
  };

  outputs = {
    nixpkgs,
    pi,
    rex,
    ...
  }: {
    devShells = nixpkgs.lib.genAttrs ["x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin"] (system: let
      pkgs = nixpkgs.legacyPackages.${system};
      youtrack-cli = pkgs.stdenvNoCC.mkDerivation rec {
        pname = "youtrack-cli";
        version = "1.2.0";
        src = pkgs.fetchurl {
          url = "https://github.com/JetBrains/youtrack-cli/releases/download/v${version}/youtrack_${version}_${pkgs.stdenv.hostPlatform.parsed.kernel.name}_${
            if pkgs.stdenv.hostPlatform.isAarch64
            then "arm64"
            else "x86_64"
          }.tar.gz";
          sha256 =
            {
              x86_64-linux = "c1ef5cf1aba2601dc00e16aa28351673f3ee2fe8533a3bd84873fec4cc6c2726";
              aarch64-linux = "24f792b434a8ed95890523008d350170fbca2226a6c42f91c754dbc01edab3ba";
              x86_64-darwin = "7981aafdd9a5a57aacf7d57515d29d88bac98fda92daf03f6aa72a4a6496477b";
              aarch64-darwin = "121167da17758737052c7a7a8d6c610199c7138ea1324461da0f3a269f5faebd";
            }.${
              system
            };
        };
        sourceRoot = ".";
        dontBuild = true;
        dontStrip = true;
        installPhase = ''
          runHook preInstall
          mkdir -p "$out/bin"
          install -m755 youtrack "$out/bin/youtrack"
          runHook postInstall
        '';
      };
    in {
      default = pkgs.mkShell {
        packages =
          [pkgs.nodejs_24 pkgs.bun pkgs.git pkgs.gh pkgs.socat youtrack-cli pi.packages.${system}.default rex.packages.${system}.default]
          # The sandbox runtime scans with rg and resolves tools with which under Node. The tests run script and ps.
          ++ nixpkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [pkgs.bubblewrap pkgs.ripgrep pkgs.which pkgs.util-linux pkgs.procps];
      };
    });
  };
}
