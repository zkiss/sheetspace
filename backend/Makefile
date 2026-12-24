.NOTPARALLEL:

.DEFAULT_GOAL := compile

.PHONY: build
build:
	./gradlew --quiet build jacocoTestCoverageVerification --rerun-tasks

.PHONY: compile
compile:
	./gradlew --quiet build -x test

.PHONY: clean
clean:
	rm -rf build .gradle .kotlin

.PHONY: test
test:
	./gradlew --quiet test --rerun jacocoTestCoverageVerification

.PHONY: lint
lint:
	./gradlew --quiet lintKotlin

# Kotlin quality findings require manual refactoring.
.PHONY: fix
fix: lint

.PHONY: run
run:
	./gradlew --quiet run

.PHONY: sync-frontend
sync-frontend:
	./gradlew --quiet copyFrontendDist
