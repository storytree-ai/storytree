export interface GitHubRemoteRow {
  readonly remote: string;
  readonly repository: { readonly owner: string; readonly name: string } | undefined;
  readonly host?: string;
  readonly withinMs?: number;
}

const at = (owner: string, name: string) => ({ owner, name });

export const GITHUB_REMOTES: readonly GitHubRemoteRow[] = [
  { remote: "git@github.com-little-forest:storytree-ai/little-forest.git", repository: at("storytree-ai", "little-forest"), host: "github.com-little-forest" },
  { remote: "git@github.com-website:storytree-ai/storytree-website", repository: at("storytree-ai", "storytree-website"), host: "github.com-website" },
  { remote: "git@github.com-storytree:storytree-ai/storytree.git", repository: at("storytree-ai", "storytree"), host: "github.com-storytree" },
  { remote: "git@github.com-my.alias_1:acme/shop.git", repository: at("acme", "shop"), host: "github.com-my.alias_1" },
  { remote: "git@github.com:acme/shop.git", repository: at("acme", "shop"), host: "github.com" },
  { remote: "git@github.com:acme/shop", repository: at("acme", "shop"), host: "github.com" },
  { remote: "ssh://git@github.com-little-forest/storytree-ai/little-forest.git", repository: at("storytree-ai", "little-forest"), host: "github.com-little-forest" },
  { remote: "ssh://git@github.com/acme/shop.git", repository: at("acme", "shop"), host: "github.com" },
  { remote: "https://github.com/acme/shop.git", repository: at("acme", "shop") },
  { remote: "https://github.com/acme/shop", repository: at("acme", "shop") },
  { remote: "https://github.com/acme/shop/", repository: at("acme", "shop") },
  { remote: "git@github.com:my_org/my.repo-name_2.git", repository: at("my_org", "my.repo-name_2"), host: "github.com" },
  { remote: "https://github.com/acme-co/site.github.io.git", repository: at("acme-co", "site.github.io") },
  { remote: "git@git.example.com:acme/shop.git", repository: undefined },
  { remote: "https://gitlab.com/acme/shop.git", repository: undefined },
  { remote: "https://mirror.example/github.com/acme/shop.git", repository: undefined },
  { remote: "https://notgithub.com/acme/shop.git", repository: undefined },
  { remote: "https://github.com.evil.example/acme/shop.git", repository: undefined },
  { remote: "git@github.com:acme/shop/extra.git", repository: undefined },
  { remote: "/home/me/github.com/acme/shop", repository: undefined },
  { remote: "see github.com/acme/shop for details", repository: undefined },
  { remote: "", repository: undefined },
  { remote: "github.com-".repeat(30000) + "!", repository: undefined, withinMs: 1000 },
];
