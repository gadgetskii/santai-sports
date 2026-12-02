#!/bin/sh
cd "$(dirname "$0")" && node swing.test.js && node link.test.js && node controller.test.js
