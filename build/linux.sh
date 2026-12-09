#!/usr/bin/env bash
# Build Foolscap for Linux: .deb, .rpm, AppImage and .tar.gz.
#
#   bash build/linux.sh            # x64 and arm64
#   bash build/linux.sh x64        # just one
#
# Run it on Linux from anywhere in the repo, after `npm install`.
# Needs dpkg-deb, rpmbuild (Debian/Ubuntu: apt install rpm) and appimagetool
# (https://github.com/AppImage/appimagetool; put it on PATH or set APPIMAGETOOL=/path/to/it).
# A missing tool skips that format and says so. Output goes to dist/linux.
set -euo pipefail
cd "$(dirname "$0")/.."

NAME=foolscap
PRODUCT=Foolscap
VERSION=$(node -p "require('./package.json').version")
SUMMARY=$(node -p "require('./package.json').description")
MAINTAINER=${MAINTAINER:-"$(git config user.name 2>/dev/null || echo "$PRODUCT") <$(git config user.email 2>/dev/null || echo "$NAME@localhost")>"}
ARCHS=("$@"); [ ${#ARCHS[@]} -eq 0 ] && ARCHS=(x64 arm64)
OUT=dist/linux
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"

have() { command -v "$1" >/dev/null 2>&1; }
APPIMAGETOOL=${APPIMAGETOOL:-$(command -v appimagetool || true)}

LONG_DESCRIPTION="A minimalist writing app: one quiet page, word count, adjustable margins,
automatic backups, a countdown timer, Hemingway mode and optional next-line suggestions."

# Debian and Ubuntu renamed a few libraries (the t64 transition); either name will do.
DEB_DEPENDS="libgtk-3-0t64 | libgtk-3-0, libnss3, libnotify4, libxss1, libxtst6, xdg-utils, libatspi2.0-0t64 | libatspi2.0-0, libuuid1, libsecret-1-0, libgbm1, libasound2t64 | libasound2"
RPM_REQUIRES="gtk3, nss, libnotify, libXScrnSaver, libXtst, xdg-utils, at-spi2-core, libuuid, libsecret, mesa-libgbm, alsa-lib"

# Shared by the .deb and .rpm: let Chromium's sandbox work where user namespaces are restricted.
POST_INSTALL=$(cat <<EOF
chmod 4755 /opt/$PRODUCT/chrome-sandbox || true
# Ubuntu 24.04 and later restrict user namespaces through AppArmor; give Foolscap a profile
# that allows them, as browsers and other Electron apps do.
if [ -f /etc/apparmor.d/abi/4.0 ] && command -v apparmor_parser >/dev/null 2>&1; then
  cp /opt/$PRODUCT/resources/apparmor-profile /etc/apparmor.d/$NAME
  apparmor_parser --replace --write-cache --skip-read-cache /etc/apparmor.d/$NAME 2>/dev/null || true
fi
EOF
)
REMOVE_PROFILE=$(cat <<EOF
if [ -f /etc/apparmor.d/$NAME ]; then
  apparmor_parser --remove /etc/apparmor.d/$NAME 2>/dev/null || true
  rm -f /etc/apparmor.d/$NAME
fi
EOF
)

# The installed layout, shared by the .deb and .rpm.
stage_root() {
  local app=$1 root=$2
  install -d "$root/opt/$PRODUCT" "$root/usr/bin"
  cp -a "$app/." "$root/opt/$PRODUCT/"
  chmod 4755 "$root/opt/$PRODUCT/chrome-sandbox"
  install -m644 build/linux/apparmor-profile "$root/opt/$PRODUCT/resources/apparmor-profile"
  ln -s "/opt/$PRODUCT/$NAME" "$root/usr/bin/$NAME"
  install -Dm644 build/linux/foolscap.desktop "$root/usr/share/applications/$NAME.desktop"
  for png in build/linux/icons/*.png; do
    local n; n=$(basename "$png" .png)
    install -Dm644 "$png" "$root/usr/share/icons/hicolor/${n}x${n}/apps/$NAME.png"
  done
  install -Dm644 LICENSE "$root/usr/share/doc/$NAME/copyright"
}

build_deb() {
  local app=$1 debarch=$2 root="$WORK/deb-$debarch"
  if ! have dpkg-deb; then echo "skipping .deb: dpkg-deb not found"; return; fi
  stage_root "$app" "$root"
  install -d "$root/DEBIAN"
  cat > "$root/DEBIAN/control" <<EOF
Package: $NAME
Version: $VERSION
Section: editors
Priority: optional
Architecture: $debarch
Maintainer: $MAINTAINER
Installed-Size: $(du -sk --exclude=DEBIAN "$root" | cut -f1)
Depends: $DEB_DEPENDS
Suggests: gnome-keyring
Description: $SUMMARY
$(echo "$LONG_DESCRIPTION" | sed 's/^/ /')
EOF
  printf '#!/bin/sh\nset -e\n%s\n' "$POST_INSTALL" > "$root/DEBIAN/postinst"
  printf '#!/bin/sh\nset -e\nif [ "$1" = remove ] || [ "$1" = purge ]; then\n%s\nfi\n' "$REMOVE_PROFILE" > "$root/DEBIAN/prerm"
  chmod 755 "$root/DEBIAN/postinst" "$root/DEBIAN/prerm"
  dpkg-deb --root-owner-group -Zxz --build "$root" "$OUT/${NAME}_${VERSION}_${debarch}.deb" >/dev/null
  echo "built $OUT/${NAME}_${VERSION}_${debarch}.deb"
}

build_rpm() {
  local app=$1 rpmarch=$2 top="$WORK/rpm-$rpmarch"
  if ! have rpmbuild; then echo "skipping .rpm: rpmbuild not found"; return; fi
  stage_root "$app" "$top/root"
  cat > "$top/$NAME.spec" <<EOF
%global debug_package %{nil}
%global __os_install_post %{nil}
%define _build_id_links none
Name: $NAME
Version: $VERSION
Release: 1
Summary: $SUMMARY
License: MIT
AutoReqProv: no
Requires: $RPM_REQUIRES

%description
$LONG_DESCRIPTION

%install
cp -a $top/root/. %{buildroot}/

%post
$POST_INSTALL

%preun
if [ "\$1" = 0 ]; then
$REMOVE_PROFILE
fi

%files
%defattr(-,root,root,-)
/opt/$PRODUCT
/usr/bin/$NAME
/usr/share/applications/$NAME.desktop
/usr/share/icons/hicolor/*/apps/$NAME.png
%license /usr/share/doc/$NAME/copyright
EOF
  rpmbuild -bb --target "$rpmarch" --define "_topdir $top/rpmbuild" "$top/$NAME.spec" >"$top/log" 2>&1 \
    || { cat "$top/log"; return 1; }
  cp "$top"/rpmbuild/RPMS/*/*.rpm "$OUT/"
  echo "built $OUT/$(basename "$top"/rpmbuild/RPMS/*/*.rpm)"
}

build_appimage() {
  local app=$1 aiarch=$2 dir="$WORK/AppDir-$aiarch"
  if [ -z "$APPIMAGETOOL" ]; then echo "skipping AppImage: appimagetool not found"; return; fi
  install -d "$dir/usr/lib/$NAME"
  cp -a "$app/." "$dir/usr/lib/$NAME/"
  install -m755 build/linux/AppRun "$dir/AppRun"
  install -m644 build/linux/foolscap.desktop "$dir/$NAME.desktop"
  install -m644 build/linux/icons/256.png "$dir/$NAME.png"
  ln -s "$NAME.png" "$dir/.DirIcon"
  for png in build/linux/icons/*.png; do
    local n; n=$(basename "$png" .png)
    install -Dm644 "$png" "$dir/usr/share/icons/hicolor/${n}x${n}/apps/$NAME.png"
  done
  local file="$OUT/$PRODUCT-$VERSION-$aiarch.AppImage"
  # --appimage-extract-and-run lets the tool work where FUSE isn't available (containers, CI).
  ARCH=$aiarch "$APPIMAGETOOL" --appimage-extract-and-run --no-appstream "$dir" "$file" >"$WORK/appimage-$aiarch.log" 2>&1 \
    || { cat "$WORK/appimage-$aiarch.log"; return 1; }
  echo "built $file"
}

build_tarball() {
  local app=$1 arch=$2 base="$NAME-$VERSION-linux-$arch"
  cp -a "$app" "$WORK/$base"
  install -m644 build/linux/foolscap.desktop build/linux/icons/512.png "$WORK/$base/"
  mv "$WORK/$base/512.png" "$WORK/$base/$NAME.png"
  tar -czf "$OUT/$base.tar.gz" -C "$WORK" "$base"
  echo "built $OUT/$base.tar.gz"
}

for arch in "${ARCHS[@]}"; do
  case $arch in
    x64)   debarch=amd64; rpmarch=x86_64;  aiarch=x86_64 ;;
    arm64) debarch=arm64; rpmarch=aarch64; aiarch=aarch64 ;;
    *) echo "unknown architecture: $arch (use x64 or arm64)"; exit 1 ;;
  esac
  # Package only what the app needs, so stray folders in the repo never end up inside it.
  npx electron-packager . "$PRODUCT" --platform=linux --arch="$arch" --executable-name="$NAME" \
    --asar --no-prune --out=dist --overwrite --ignore='^/(?!(src|package\.json|LICENSE|README\.md)($|/))' >/dev/null
  app="dist/$PRODUCT-linux-$arch"
  # The packager leaves its top folder readable by its owner only; every user needs to run the app.
  chmod -R u+rwX,go+rX,go-w "$app"
  build_deb "$app" "$debarch"
  build_rpm "$app" "$rpmarch"
  build_appimage "$app" "$aiarch"
  build_tarball "$app" "$arch"
done
