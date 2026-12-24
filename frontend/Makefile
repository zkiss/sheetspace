.PHONY: install
install: dependencies
	npm run setup:browser

.PHONY: dependencies
dependencies:
	npm ci --strict-peer-deps

.PHONY: build
build: test compile

.PHONY: compile
compile: lint
	npm run build:assets

.PHONY: clean
clean:
	rm -rf coverage dist node_modules

.PHONY: test
test: install
	npm run test:coverage

.PHONY: lint
lint: dependencies
	npm run lint

.PHONY: fix
fix: dependencies
	npm run lint -- --fix

.PHONY: dev
dev:
	npm run dev
