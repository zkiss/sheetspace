.DEFAULT_GOAL := build

.PHONY: build frontend backend

.PHONY: setup
setup:
	$(MAKE) -C frontend install

build: setup
	bash -n quota-run
	python3 -B -m unittest discover -s tests
	$(MAKE) -C backend test compile
	$(MAKE) -C frontend test build
	$(MAKE) -C backend sync-frontend

frontend:
	$(MAKE) -C frontend dev

backend:
	$(MAKE) -C backend run
