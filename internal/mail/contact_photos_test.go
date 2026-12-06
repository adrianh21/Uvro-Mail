package mail

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"google.golang.org/api/option"
	"google.golang.org/api/people/v1"
)

var (
	photoJPEG = []byte("\xFF\xD8\xFF\xE0fake jpeg")
	photoPNG  = []byte("\x89PNG\x0D\x0A\x1A\x0Afake png")
)

// fakePeople serves the People API lists and the photos.
type fakePeople struct {
	mu        sync.Mutex
	contacts  []*people.Person
	others    []*people.Person
	photos    map[string][]byte // path → bytes
	downloads map[string]int
	fail      int // status for the lists
	failMsg   string
}

func (f *fakePeople) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if strings.HasPrefix(r.URL.Path, "/photo/") {
		f.downloads[r.URL.Path]++
		if r.URL.Query().Get("sz") != "96" {
			http.Error(w, "size missing", http.StatusBadRequest)
			return
		}
		b, ok := f.photos[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Write(b)
		return
	}
	if f.fail != 0 {
		w.WriteHeader(f.fail)
		json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": f.fail, "message": f.failMsg}})
		return
	}
	switch r.URL.Path {
	case "/v1/people/me/connections":
		if r.URL.Query().Get("personFields") != "emailAddresses,photos" {
			http.Error(w, "personFields", http.StatusBadRequest)
			return
		}
		json.NewEncoder(w).Encode(people.ListConnectionsResponse{Connections: f.contacts})
	case "/v1/otherContacts":
		if r.URL.Query().Get("readMask") != "emailAddresses,photos" || len(r.URL.Query()["sources"]) != 2 {
			http.Error(w, "readMask/sources", http.StatusBadRequest)
			return
		}
		json.NewEncoder(w).Encode(people.ListOtherContactsResponse{OtherContacts: f.others})
	default:
		http.NotFound(w, r)
	}
}

// toServer sends every request (photo addresses on Google's servers
// included) to the fake.
type toServer struct{ base *url.URL }

func (t toServer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.URL.Scheme, r.URL.Host = t.base.Scheme, t.base.Host
	return http.DefaultTransport.RoundTrip(r)
}

func person(photo string, def bool, emails ...string) *people.Person {
	p := &people.Person{}
	for _, e := range emails {
		p.EmailAddresses = append(p.EmailAddresses, &people.EmailAddress{Value: e})
	}
	if photo != "" {
		p.Photos = []*people.Photo{{Url: "https://lh3.googleusercontent.com" + photo, Default: def}}
	}
	return p
}

func newPhotoService(t *testing.T, f *fakePeople) *MailService {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	base, _ := url.Parse(srv.URL)
	saved := photoClient
	photoClient = &http.Client{Transport: toServer{base}}
	t.Cleanup(func() { photoClient = saved })

	pp, err := people.NewService(context.Background(), option.WithEndpoint(srv.URL+"/"), option.WithHTTPClient(srv.Client()))
	if err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	return &MailService{pp: pp, store: store, photoPoke: make(chan struct{}, 1)}
}

func photoEmails(list []ContactPhoto) map[string]string {
	out := map[string]string{}
	for _, p := range list {
		out[p.Email] = p.ContentType
	}
	return out
}

func TestContactPhotos(t *testing.T) {
	f := &fakePeople{
		contacts: []*people.Person{person("/photo/ana", false, "Ana@Example.com", "ana@work.test")},
		others: []*people.Person{
			person("/photo/ana-profile", false, "ana@example.com"), // your contact's photo wins
			person("/photo/ben", false, "ben@example.com"),
			person("/photo/default", true, "cy@example.com"), // Google's generated letter
			person("/photo/html", false, "dee@example.com"),  // not an image
			person("", false, "eve@example.com"),
		},
		photos: map[string][]byte{
			"/photo/ana": photoJPEG, "/photo/ana-profile": photoPNG, "/photo/ben": photoPNG,
			"/photo/html": []byte("<html><script>alert(1)</script>"),
		},
		downloads: map[string]int{},
	}
	m := newPhotoService(t, f)
	ctx := context.Background()
	all := []string{"ana@example.com", "ANA@work.test", "ben@example.com", "cy@example.com", "dee@example.com", "eve@example.com"}

	// Off: nothing, not even a request.
	if got, err := m.ContactPhotos(ctx, all); err != nil || len(got) != 0 {
		t.Fatalf("off: %v, %v", got, err)
	}

	if err := m.EnableContactPhotos(ctx); err != nil {
		t.Fatal(err)
	}
	got, err := m.ContactPhotos(ctx, all)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"ana@example.com": "image/jpeg", "ana@work.test": "image/jpeg", "ben@example.com": "image/png"}
	if g := photoEmails(got); len(g) != len(want) || g["ana@example.com"] != want["ana@example.com"] ||
		g["ana@work.test"] != want["ana@work.test"] || g["ben@example.com"] != want["ben@example.com"] {
		t.Fatalf("photos = %v, want %v", g, want)
	}

	// Shown again: from the cache, failures included.
	if _, err := m.ContactPhotos(ctx, all); err != nil {
		t.Fatal(err)
	}
	if f.downloads["/photo/ben"] != 1 || f.downloads["/photo/html"] != 1 || f.downloads["/photo/ana-profile"] != 0 || f.downloads["/photo/default"] != 0 {
		t.Fatalf("downloads = %v", f.downloads)
	}

	// Ben is gone and Ana has a new photo.
	f.mu.Lock()
	f.contacts = []*people.Person{person("/photo/ana2", false, "ana@example.com")}
	f.others = nil
	f.photos["/photo/ana2"] = photoPNG
	f.mu.Unlock()
	if err := m.refreshPhotos(ctx); err != nil {
		t.Fatal(err)
	}
	got, _ = m.ContactPhotos(ctx, all)
	if g := photoEmails(got); len(g) != 1 || g["ana@example.com"] != "image/png" {
		t.Fatalf("after refresh = %v", g)
	}

	// Off forgets them.
	if err := m.SetContactPhotos(false); err != nil {
		t.Fatal(err)
	}
	if left, _ := m.store.photos(all); len(left) != 0 {
		t.Fatalf("kept %d photos after turning off", len(left))
	}
}

func TestContactPhotosErrors(t *testing.T) {
	f := &fakePeople{downloads: map[string]int{}, photos: map[string][]byte{}}
	m := newPhotoService(t, f)
	ctx := context.Background()

	f.fail, f.failMsg = http.StatusForbidden, "Request had insufficient authentication scopes."
	if err := m.refreshPhotos(ctx); !insufficientScope(err) {
		t.Fatalf("missing scope: %v", err)
	}
	f.failMsg = "People API has not been used in project 123 before or it is disabled."
	if err := m.EnableContactPhotos(ctx); !errors.Is(err, ErrPeopleAPIOff) {
		t.Fatalf("API off: %v", err)
	}
	if m.contactPhotos.Load() {
		t.Fatal("turned on after an error")
	}
}

func TestPhotoURL(t *testing.T) {
	for _, tc := range []struct {
		photos []*people.Photo
		want   string
	}{
		{nil, ""},
		{[]*people.Photo{{Url: "https://lh3.googleusercontent.com/a/x", Default: true}}, ""},
		{[]*people.Photo{{Url: "http://lh3.googleusercontent.com/a/x"}}, ""},
		{[]*people.Photo{{Url: "https://evil.example/googleusercontent.com/x"}}, ""},
		{[]*people.Photo{{Url: "https://lh3.googleusercontent.com.evil.example/x"}}, ""},
		{[]*people.Photo{{Url: "https://lh3.googleusercontent.com/a/x?sz=50"}}, "https://lh3.googleusercontent.com/a/x?sz=96"},
		{[]*people.Photo{
			{Url: "https://lh3.googleusercontent.com/other"},
			{Url: "https://lh3.googleusercontent.com/main", Metadata: &people.FieldMetadata{Primary: true}},
		}, "https://lh3.googleusercontent.com/main?sz=96"},
	} {
		if got := photoURL(tc.photos); got != tc.want {
			t.Errorf("photoURL(%v) = %q, want %q", tc.photos, got, tc.want)
		}
	}
}
