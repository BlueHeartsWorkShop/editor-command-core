import { defineConfig, type DefaultTheme, type HeadConfig } from "vitepress";

const base = "/editor-command-core/";
const site = `https://blueheartsworkshop.github.io${base}`;
const repo = "https://github.com/BlueHeartsWorkShop/editor-command-core";
const demo = `${site}demo/`;
const description =
  "Zero-dependency TypeScript editor core: priority async command queue, transactional undo/redo, and a lightweight PDA/FSM toolset manager.";
const descriptionKo =
  "의존성 없는 TypeScript 에디터 코어: 우선순위 비동기 커맨드 큐, 트랜잭션 undo/redo, 경량 PDA/FSM 도구 관리자.";

type MarkdownIt = Parameters<NonNullable<NonNullable<Parameters<typeof defineConfig>[0]["markdown"]>["config"]>>[0];

/**
 * Markdown sources link to `page.md` / `page.ko.md` so they work on GitHub.
 * On the site, Korean pages are rewritten to `/ko/`, so map those links here.
 */
function bilingualLinks(md: MarkdownIt): void {
  md.core.ruler.push("bilingual-links", (state) => {
    for (const block of state.tokens) {
      for (const token of block.children ?? []) {
        if (token.type !== "link_open") continue;
        const match = /^(?:\.\/)?([\w-]+)(\.ko)?\.md(#.*)?$/.exec(token.attrGet("href") ?? "");
        if (!match) continue;
        const [, page, korean, hash = ""] = match;
        const path = page === "index" ? "" : page;
        token.attrSet("href", `${korean ? "/ko/" : "/"}${path}${hash}`);
      }
    }
  });
}

/** `guide.md` -> `guide`, `ko/index.md` -> `ko/` */
const toRoute = (path: string) => path.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "");

function sidebar(prefix: string, titles: readonly string[]): DefaultTheme.Sidebar {
  const pages = ["guide", "frameworks", "architecture", "comparison", "api", "releasing"];
  return [{ items: pages.map((page, i) => ({ text: titles[i]!, link: `${prefix}/${page}` })) }];
}

export default defineConfig({
  title: "editor-command-core",
  description,
  base,
  cleanUrls: true,
  lastUpdated: true,
  sitemap: { hostname: site },
  rewrites: { ":page.ko.md": "ko/:page.md" },
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: `${base}favicon.svg` }],
    ["meta", { property: "og:image", content: `${site}og-image.png` }],
    ["meta", { property: "og:image:width", content: "1200" }],
    ["meta", { property: "og:image:height", content: "630" }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
    ["meta", { name: "twitter:image", content: `${site}og-image.png` }],
  ],
  markdown: { config: bilingualLinks },

  transformHead({ pageData }) {
    if (pageData.isNotFound) return [];
    const path = pageData.relativePath;
    const isKorean = path.startsWith("ko/");
    const english = isKorean ? path.slice(3) : path;
    const url = site + toRoute(path);
    const englishUrl = site + toRoute(english);
    const title = pageData.title || "editor-command-core";
    const summary = pageData.description || (isKorean ? descriptionKo : description);
    const head: HeadConfig[] = [
      ["link", { rel: "canonical", href: url }],
      ["link", { rel: "alternate", hreflang: "en", href: englishUrl }],
      ["link", { rel: "alternate", hreflang: "ko", href: `${site}ko/${toRoute(english)}` }],
      ["link", { rel: "alternate", hreflang: "x-default", href: englishUrl }],
      ["meta", { property: "og:type", content: "website" }],
      ["meta", { property: "og:site_name", content: "editor-command-core" }],
      ["meta", { property: "og:title", content: title }],
      ["meta", { property: "og:description", content: summary }],
      ["meta", { property: "og:url", content: url }],
      ["meta", { property: "og:locale", content: isKorean ? "ko_KR" : "en_US" }],
    ];
    return head;
  },

  themeConfig: {
    socialLinks: [{ icon: "github", link: repo }],
    search: {
      provider: "local",
      options: {
        locales: {
          ko: {
            translations: {
              button: { buttonText: "검색", buttonAriaLabel: "검색" },
              modal: {
                displayDetails: "상세 목록 보기",
                resetButtonTitle: "검색어 지우기",
                backButtonTitle: "닫기",
                noResultsText: "검색 결과가 없습니다",
                footer: {
                  selectText: "선택",
                  selectKeyAriaLabel: "엔터",
                  navigateText: "이동",
                  navigateUpKeyAriaLabel: "위쪽 화살표",
                  navigateDownKeyAriaLabel: "아래쪽 화살표",
                  closeText: "닫기",
                  closeKeyAriaLabel: "ESC",
                },
              },
            },
          },
        },
      },
    },
  },

  locales: {
    root: {
      label: "English",
      lang: "en-US",
      description,
      themeConfig: {
        nav: [
          { text: "Guide", link: "/guide" },
          { text: "API", link: "/api" },
          { text: "Live Demo", link: demo },
          { text: "Changelog", link: `${repo}/blob/main/CHANGELOG.md` },
        ],
        sidebar: sidebar("", ["Guide", "Frameworks", "Architecture", "Comparison", "API Reference", "Releasing"]),
        editLink: { pattern: `${repo}/edit/main/docs/:path`, text: "Edit this page on GitHub" },
        footer: { message: "Released under the MIT License.", copyright: "BlueHeartsWorkShop" },
      },
    },
    ko: {
      label: "한국어",
      lang: "ko-KR",
      link: "/ko/",
      description: descriptionKo,
      themeConfig: {
        nav: [
          { text: "가이드", link: "/ko/guide" },
          { text: "API", link: "/ko/api" },
          { text: "라이브 데모", link: demo },
          { text: "변경 이력", link: `${repo}/blob/main/CHANGELOG.ko.md` },
        ],
        sidebar: sidebar("/ko", ["가이드", "프레임워크", "아키텍처", "비교", "API 레퍼런스", "릴리스"]),
        // `:path` is the source file, so rewritten pages still resolve to `page.ko.md`.
        editLink: { pattern: `${repo}/edit/main/docs/:path`, text: "GitHub에서 이 페이지 수정" },
        footer: { message: "MIT 라이선스로 배포됩니다.", copyright: "BlueHeartsWorkShop" },
        outline: { label: "이 페이지 목차" },
        docFooter: { prev: "이전", next: "다음" },
        lastUpdated: { text: "마지막 수정" },
        darkModeSwitchLabel: "화면 모드",
        lightModeSwitchTitle: "라이트 모드로 전환",
        darkModeSwitchTitle: "다크 모드로 전환",
        sidebarMenuLabel: "메뉴",
        returnToTopLabel: "맨 위로",
        langMenuLabel: "언어 변경",
        skipToContentLabel: "본문으로 건너뛰기",
        notFound: {
          title: "페이지를 찾을 수 없습니다",
          quote: "주소가 바뀌었거나 삭제된 페이지입니다.",
          linkLabel: "홈으로 이동",
          linkText: "홈으로",
        },
      },
    },
  },
});
