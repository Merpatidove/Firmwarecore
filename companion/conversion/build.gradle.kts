import org.jetbrains.kotlin.gradle.ExperimentalWasmDsl

plugins {
	alias(libs.plugins.kotlin.multiplatform)
}

kotlin {
	@OptIn(ExperimentalWasmDsl::class)
	wasmJs {
		browser()
	}

	jvm()

	jvmToolchain(17)

	sourceSets {
		commonMain.dependencies {
			implementation(libs.korlibs.compression)
			implementation(libs.ksoup)
			implementation(libs.pdf.core)
		}

		commonTest.dependencies {
			implementation(kotlin("test"))
			implementation(libs.kotlinx.coroutines.test)
		}
	}
}
