.DEFAULT_GOAL := build

.PHONY: build test compile test-tools fix setup frontend backend

build: test-tools
	$(MAKE) -C frontend build
	$(MAKE) -C backend build

test: test-tools
	$(MAKE) -C frontend test
	$(MAKE) -C backend test

compile:
	$(MAKE) -C frontend compile
	$(MAKE) -C backend compile

test-tools:
	python3 -B -m unittest discover -s tests

fix:
	$(MAKE) -C frontend fix
	$(MAKE) -C backend fix

setup:
	$(MAKE) -C frontend install

frontend:
	$(MAKE) -C frontend dev

backend:
	$(MAKE) -C backend run
