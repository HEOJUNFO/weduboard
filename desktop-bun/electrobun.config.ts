import type { ElectrobunConfig } from "electrobun";

export default {
	app: {
		name: "WeduBoard",
		identifier: "com.weduboard.desktop",
		version: "0.2.0",
		description: "写写画画就能出题的桌面教研工作台",
	},
	release: {
		baseUrl: process.env["WEDUBOARD_RELEASE_BASE_URL"]?.trim() || "https://dl.weduboard.com/releases",
		generatePatch: true,
	},
	build: {
		mainProcess: "bun",
		bun: {
			entrypoint: "src/bun/index.ts",
		},
		watch: ["src/bun", "../server/src"],
		copy: process.env["WEDUBOARD_DEV_URL"] ? {} : {
			"../web/dist": "web-dist",
		},
		mac: {
			bundleCEF: false,
			icons: "assets/icon.iconset",
		},
		linux: {
			bundleCEF: false,
			icon: "assets/icon.png",
		},
		win: {
			bundleCEF: false,
			icon: "assets/icon.ico",
		},
	},
} satisfies ElectrobunConfig;
