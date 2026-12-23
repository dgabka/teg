{
  inputs = {
    nixpkgs.follows = "pi/nixpkgs";
    pi.url = "github:earendil-works/pi/v1.10.0";
    rex.url = "https://pkgs.superlogical.com/rex/nix/stable.tar.gz";
  };

  outputs = { nixpkgs, pi, rex, ... }: {
    devShells = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ] (system:
      let pkgs = nixpkgs.legacyPackages.${system}; in {
        default = pkgs.mkShell {
          packages = [ pkgs.nodejs_24 pkgs.bun pkgs.git pkgs.gh pkgs.socat pi.packages.${system}.default rex.packages.${system}.default ]
            # The sandbox runtime scans with rg and resolves tools with which under Node. The tests run script and ps.
            ++ nixpkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [ pkgs.bubblewrap pkgs.ripgrep pkgs.which pkgs.util-linux pkgs.procps ];
        };
      });
  };
}
