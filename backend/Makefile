.NOTPARALLEL:

.DEFAULT_GOAL := compile

.PHONY: build
build: sync-frontend
	./gradlew --quiet build jacocoTestCoverageVerification --rerun-tasks

.PHONY: compile
compile: sync-frontend
	./gradlew --quiet build -x test

.PHONY: test
test:
	./gradlew --quiet test --rerun jacocoTestCoverageVerification

.PHONY: lint
lint:
	./gradlew --quiet checkstyleMain checkstyleTest

# Checkstyle's file-length rule requires manual refactoring.
.PHONY: fix
fix: lint

.PHONY: run
run:
	./gradlew --quiet run

.PHONY: sync-frontend
sync-frontend:
	./gradlew --quiet copyFrontendDist
