#!/bin/bash
# Run once on the Linux VM, with sudo (asks for the VM password), after first-boot.sh:
#   ssh -t pilight-linux 'sudo bash ~/pilight-vm/container-setup.sh'
# Installs Podman, which build-release.sh uses to build the Linux packages on an older Ubuntu.
set -euo pipefail
apt-get update
apt-get install -y podman uidmap passt
podman --version
