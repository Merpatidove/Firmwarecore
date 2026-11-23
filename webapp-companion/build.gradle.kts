import org.jetbrains.kotlin.gradle.targets.wasm.yarn.WasmYarnPlugin
import org.jetbrains.kotlin.gradle.targets.wasm.yarn.WasmYarnRootExtension

plugins {
	alias(libs.plugins.kotlin.multiplatform) apply false
	alias(libs.plugins.kotlin.compose) apply false
	alias(libs.plugins.jetbrains.compose) apply false
}

plugins.withType<WasmYarnPlugin> {
	the<WasmYarnRootExtension>().reportNewYarnLock = true
}

val assembleWebSite by tasks.registering(Sync::class) {
	group = "distribution"
	description = "Stages the Compose/Wasm book sender for GitHub Pages."
	val siteDirectory = layout.buildDirectory.dir("webSite")

	dependsOn(":webApp:wasmJsBrowserDistribution")
	from(project(":webApp").layout.buildDirectory.dir("dist/wasmJs/productionExecutable"))
	into(siteDirectory)
	doLast {
		val site = siteDirectory.get().asFile
		val assets = site.walkTopDown()
			.filter { it.isFile }
			.map { "./${it.relativeTo(site).invariantSeparatorsPath}" }
			.filterNot {
				it == "./asset-manifest.json" ||
					it.endsWith(".map") ||
					it.endsWith(".LICENSE.txt")
			}
			.sorted()
			.joinToString(prefix = "[\n  \"", separator = "\",\n  \"", postfix = "\"\n]\n")
		site.resolve("asset-manifest.json").writeText(assets)
	}
}

tasks.register("checkWeb") {
	group = "verification"
	description = "Runs Wasm conversion and browser checks, then stages the Pages site."

	dependsOn(
		":conversionCore:wasmJsBrowserTest",
		":webApp:wasmJsBrowserTest",
		assembleWebSite,
	)
}
