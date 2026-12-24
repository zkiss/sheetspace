.DEFAULT_GOAL := build

.PHONY: build test compile clean test-tools fix setup frontend backend

build:
	$(MAKE) -C frontend build
	$(MAKE) -C backend build

test:
	$(MAKE) -C frontend test
	$(MAKE) -C backend test

compile:
	$(MAKE) -C frontend compile
	$(MAKE) -C backend compile

clean:
	$(MAKE) -C frontend clean
	$(MAKE) -C backend clean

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
