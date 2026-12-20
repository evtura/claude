BUILD_DIR     := dist
# Every skill is authored in and owned by this repo.
ALL_SKILLS    := evtura-overview crafting-envoy-xds \
                 evtura-mcp-server evtura-activation \
                 evtura-workspace evtura-cert evtura-envoy-server \
                 evtura-envoy-node evtura-envoy-snapshot evtura-envoy-config evtura-otel-config \
                 evtura-otel-snapshot \
                 evtura-ai-provider evtura-validation-workflow \
                 evtura-user evtura-demo

.PHONY: build
build: validate check-shim package-skills

.PHONY: validate
validate:
	@echo "validating JSON manifests"
	@jq -e '.mcpServers.evtura.command and .mcpServers.evtura.args' .mcp.json > /dev/null
	@test -f shim/dist/evtura-mcp-shim.cjs || { echo "missing shim/dist/evtura-mcp-shim.cjs (it is committed) — run 'make shim'"; exit 1; }
	@for s in $(ALL_SKILLS); do \
		test -f skills/$$s/SKILL.md || { echo "missing skills/$$s/SKILL.md"; exit 1; }; \
		head -1 skills/$$s/SKILL.md | grep -q '^---$$' || { echo "skills/$$s/SKILL.md missing frontmatter"; exit 1; }; \
	done
	@echo "ok"

.PHONY: install-skills
install-skills:
	@mkdir -p $(HOME)/.claude/skills
	@for s in $(ALL_SKILLS); do \
		target="$(HOME)/.claude/skills/$$s"; \
		src="$(CURDIR)/skills/$$s"; \
		if [ -L "$$target" ] || [ -e "$$target" ]; then rm -rf "$$target"; fi; \
		ln -s "$$src" "$$target"; \
		echo "symlinked $$target -> $$src"; \
	done

.PHONY: uninstall-skills
uninstall-skills:
	@for s in $(ALL_SKILLS); do \
		target="$(HOME)/.claude/skills/$$s"; \
		src="$(CURDIR)/skills/$$s"; \
		if [ -L "$$target" ]; then \
			link=$$(readlink "$$target"); \
			if [ "$$link" = "$$src" ]; then \
				rm "$$target"; \
				echo "removed $$target"; \
			else \
				echo "skipping $$target (symlink points elsewhere: $$link)"; \
			fi; \
		elif [ -e "$$target" ]; then \
			echo "skipping $$target (not a symlink — not touching a real file/directory)"; \
		fi; \
	done

# The bundle shim/dist/evtura-mcp-shim.cjs is committed, so .mcp.json works
# on a fresh clone with no build step. Run `make shim` after changing
# shim/src or shim's dependencies, and commit the new bundle with the change.
.PHONY: shim
shim:
	@cd shim && npm ci && npm run build

# Fails if the committed bundle doesn't match a fresh build of shim/src.
.PHONY: check-shim
check-shim:
	@test -d shim/node_modules || (cd shim && npm ci)
	@tmp=$$(mktemp -d) && \
	(cd shim && SHIM_OUTFILE="$$tmp/evtura-mcp-shim.cjs" npm run --silent build > /dev/null) && \
	if cmp -s "$$tmp/evtura-mcp-shim.cjs" shim/dist/evtura-mcp-shim.cjs && \
		cmp -s "$$tmp/THIRD_PARTY_NOTICES.txt" shim/dist/THIRD_PARTY_NOTICES.txt; then \
		rm -rf "$$tmp"; echo "shim bundle is up to date"; \
	else \
		rm -rf "$$tmp"; echo "shim/dist/evtura-mcp-shim.cjs is stale — run 'make shim' and commit it"; exit 1; \
	fi

# The config file has no defaultProfile, so the check picks a profile to
# connect as: EVTURA_TEST_PROFILE, Amber unless set.
.PHONY: test-shim
test-shim: shim
	@EVTURA_CONFIG_FILE="$${EVTURA_CONFIG_FILE:-../demo/keys/claude.config.json}" \
		EVTURA_TEST_PROFILE="$${EVTURA_TEST_PROFILE:-Amber}" node shim/test-connection.mjs

# The shim's own tests, against a fake Evtura MCP server: no deployment needed.
.PHONY: shim-unit-test
shim-unit-test:
	@test -d shim/node_modules || (cd shim && npm ci)
	@cd shim && npm run --silent build > /dev/null && npm test

.PHONY: package-skills
package-skills: $(BUILD_DIR)
	@for s in $(ALL_SKILLS); do \
		rm -f $(BUILD_DIR)/$$s.zip; \
		(cd skills && python3 -m zipfile -c ../$(BUILD_DIR)/$$s.zip $$s); \
		echo "wrote $(BUILD_DIR)/$$s.zip"; \
	done

$(BUILD_DIR):
	mkdir -p $(BUILD_DIR)

.PHONY: clean
clean:
	rm -rf $(BUILD_DIR)
