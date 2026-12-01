import assert from 'node:assert/strict'
import { test } from 'node:test'
import { configureLocale } from '../localization/i18n.js'
import { describePasskey } from './passkeyMetadata.js'

test('passkey labels are translated, and each transport is translated before the list is joined', () => {
  try {
    configureLocale('en-US', 'en-US')
    const unknown = describePasskey({
      aaguid: null,
      backedUp: false,
      transports: ['internal', 'usb'],
    })
    assert.equal(unknown.transportLabel, 'Built-in and USB')

    configureLocale('ja-JP', 'ja-JP')
    const generic = describePasskey({
      aaguid: null,
      backedUp: false,
      transports: [],
    })
    assert.equal(generic.defaultLabel, 'パスキー')
    assert.equal(generic.transportLabel, '')

    configureLocale('fr-FR', 'fr-FR')
    const phone = describePasskey({
      aaguid: null,
      backedUp: false,
      transports: ['hybrid', 'cable', 'internal'],
    })
    // "cable" is the older id for "hybrid", so the shared label appears once.
    assert.equal(phone.transportLabel, 'Hybride / QR et Intégré')
    assert.equal(phone.defaultLabel, 'Téléphone à proximité')

    // Product names are not translated.
    const known = describePasskey({
      aaguid: 'D548826E-79B4-DB40-A3D8-11116F7E8349',
      backedUp: true,
      transports: ['hybrid'],
    })
    assert.equal(known.defaultLabel, 'Bitwarden')
  } finally {
    configureLocale('en-US', 'en-US')
  }
})
