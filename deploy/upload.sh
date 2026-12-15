#!/bin/bash
# Uploads the image (named by its image id) and the snapshot sets' big files to the private bucket; an object that is
# already there with the same sha256 and size is skipped. The JSON files are static assets of the site, not uploaded.
# Env: WASMDROID_IMAGE_DIR (android.erofs + android.id), SET_DIR (<resolution>/<look>/{home.kwsnap.gz,data.kwsparse.gz}),
# SET_PREFIX (the sets' path in the bucket; the page reads lineage/v5).
set -euo pipefail
D=$(cd "$(dirname "$0")" && pwd); R=$(dirname "$D")
img=${WASMDROID_IMAGE_DIR:?a folder with android.erofs and android.id}
SET=${SET_DIR:-$R/set}
P=${SET_PREFIX:-lineage/v5}
id=$(cat "$img/android.id"); hex=${id##*-}
[[ $hex =~ ^[0-9a-f]{16}$ ]] || { echo "upload.sh: bad image id $id" >&2; exit 1; }
node "$D/r2-put.mjs" "$img/android.erofs" "distros/android-$hex.erofs" --if-changed
for res in 1080 1440; do
	for look in dark light dark-8 light-8; do
		for f in home.kwsnap.gz data.kwsparse.gz; do
			node "$D/r2-put.mjs" "$SET/$res/$look/$f" "$P/$res/$look/$f" --if-changed
		done
	done
done
echo "upload: done (image key distros/android-$hex.erofs, sets $P/)"
